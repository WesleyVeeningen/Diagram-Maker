import AppKit
import DMCore
import DMSession
import DMSpec
import DMWorkbook
import Foundation
import Synchronization
import Testing
import UniformTypeIdentifiers

@testable import DMAppUI
@testable import DMPostgres

// The connect sheet and the Keychain rule on reopen (#104), with no database and no window: the
// service is a fake that never opens a socket, and the store keeps passwords in memory. The real
// Keychain store is tested against a keychain file of its own in DMPostgresTests.

/// Signs in to nothing. Every connection it hands out is already closed, so reading from it fails
/// at once, before any socket is opened.
nonisolated final class FakeDatabases: DatabaseService {
    struct Attempt: Equatable, Sendable {
        var login: DatabaseLogin
        var password: Password
    }

    private let state = Mutex<(attempts: [Attempt], refuse: DatabaseError?)>(([], nil))
    let tables: [CatalogTable]

    init(tables: [CatalogTable] = [], refuse: DatabaseError? = nil) {
        self.tables = tables
        state.withLock { $0.refuse = refuse }
    }

    var attempts: [Attempt] { state.withLock { $0.attempts } }

    func open(_ login: DatabaseLogin, password: Password) async throws -> DatabaseConnection {
        let refuse = state.withLock { state in
            state.attempts.append(Attempt(login: login, password: password))
            return state.refuse
        }
        if let refuse { throw refuse }
        let database = try DatabaseConnection(login, password: password, limits: .standard)
        await database.close()
        return database
    }

    func tables(in database: DatabaseConnection) async throws -> [CatalogTable] { tables }
}

private let catalog = [
    CatalogTable(schema: "public", name: "orders", isView: false),
    CatalogTable(schema: "public", name: "returns", isView: false),
    CatalogTable(schema: "sales", name: "q1", isView: true),
]

@MainActor @Suite struct ConnectModelTests {
    func model(
        _ service: FakeDatabases = FakeDatabases(tables: catalog),
        store: MemoryCredentialStore = MemoryCredentialStore(),
        finish: @escaping (DatabaseConnection, DatabaseTableRequest?) -> Void = { _, _ in }
    ) -> ConnectModel {
        ConnectModel(purpose: .open, service: service, store: store) { database, request, _ in
            finish(database, request)
        }
    }

    func fill(_ model: ConnectModel, host: String = "db.example.test") {
        model.host = host
        model.database = "sales"
        model.user = "reader"
        model.password = "typed-secret-41"
    }

    @Test func `the SSL mode verifies the certificate for any host but this machine`() {
        let model = model()
        #expect(model.host == "localhost")
        #expect(model.sslMode == .prefer)
        model.host = "db.example.com"
        #expect(model.sslMode == .verifyFull)
        model.host = " 127.0.0.1 "
        #expect(model.sslMode == .prefer)
        // Once picked, it stays picked
        model.sslMode = .require
        model.host = "db.example.com"
        #expect(model.sslMode == .require)
    }

    @Test func `the form names the field that's missing, never what's in it`() {
        let model = model()
        model.host = ""
        #expect(model.problem == "Enter the database host")
        model.host = "db"
        model.port = "70000"
        #expect(model.problem == "The port must be a number from 1 to 65535")
        model.port = " 6543 "
        #expect(model.problem == "Enter the database name")
        model.database = "sales"
        #expect(model.problem == "Enter the user name")
        model.user = "reader"
        #expect(model.problem == nil)
        #expect(model.canSubmit)
        #expect(
            model.login
                == DatabaseLogin(
                    host: "db", port: 6543, database: "sales", user: "reader", sslMode: .verifyFull)
        )
    }

    @Test func `a sign-in saves the password in the store, clears the field and lists the tables`()
        async throws
    {
        let service = FakeDatabases(tables: catalog)
        let store = MemoryCredentialStore()
        let model = model(service, store: store)
        fill(model)
        model.submit()
        #expect(model.activity == .connecting)
        await model.settled()

        let login = try #require(model.login)
        #expect(service.attempts == [.init(login: login, password: Password("typed-secret-41"))])
        #expect(try store.password(for: login) == Password("typed-secret-41"))
        #expect(model.password.isEmpty)
        #expect(model.error == nil)
        #expect(model.step == .table)
        #expect(model.schemas == ["public", "sales"])
        #expect(model.schema == "public")
        #expect(model.selectedTable?.name == "orders")
        model.selectSchema("sales")
        #expect(model.selectedTable?.name == "q1")
    }

    @Test func `without Remember, nothing is saved`() async {
        let store = MemoryCredentialStore()
        let model = model(store: store)
        fill(model)
        model.remember = false
        model.submit()
        await model.settled()
        #expect(model.step == .table)
        #expect(store.allPasswords.isEmpty)
    }

    @Test func `a refused sign-in saves nothing and says so without the typed values`() async {
        let service = FakeDatabases(
            refuse: DatabaseError(.connectFailed, "Postgres rejected the user name or password"))
        let store = MemoryCredentialStore()
        let model = model(service, store: store)
        fill(model, host: "secret-host.example.test")
        model.submit()
        await model.settled()
        #expect(model.step == .login)
        #expect(model.activity == nil)
        #expect(store.allPasswords.isEmpty)
        let error = model.error
        #expect(error == "Postgres rejected the user name or password")
        for typed in ["typed-secret-41", "reader", "secret-host", "sales"] {
            #expect(error?.contains(typed) == false)
        }
        // Kept, so a typo in the user name doesn't mean typing it again
        #expect(model.password == "typed-secret-41")
    }

    @Test func `an error that isn't the database's gets a fixed sentence`() {
        struct Leaky: Error, CustomStringConvertible {
            var description: String { "failed for typed-secret-41" }
        }
        #expect(ConnectModel.message(Leaky()) == "The table couldn't be read")
        #expect(
            ConnectModel.message(DatabaseError(.timeout, "The query took too long and was stopped"))
                == "The query took too long and was stopped")
    }

    @Test func `Open reads the picked table, with the row limit, and closes the sheet`()
        async throws
    {
        var opened: DatabaseTableRequest?
        var dismissed = false
        let model = model { _, request in opened = request }
        model.dismiss = { dismissed = true }
        fill(model)
        model.submit()
        await model.settled()

        model.tableId = "public.returns"
        model.rowLimit = "0"
        #expect(model.problem == "The row limit must be a whole number above 0")
        model.rowLimit = "2.5"
        #expect(!model.canSubmit)
        model.rowLimit = " 1000 "
        #expect(model.canSubmit)
        model.submit()
        // Busy at once, so a second Open can't start a second read
        #expect(model.activity == .reading(rows: 0))
        #expect(!model.canSubmit)
        await model.settled()
        #expect(opened == DatabaseTableRequest(schema: "public", table: "returns", rowLimit: 1000))
        #expect(dismissed)
    }

    @Test func `Cancel stops the sign-in first, then closes the sheet`() async {
        var dismissed = 0
        let model = model()
        model.dismiss = { dismissed += 1 }
        fill(model)
        model.submit()
        model.cancel()
        await model.settled()
        #expect(model.activity == nil)
        #expect(model.error == nil)
        #expect(dismissed == 0)
        model.cancel()
        #expect(dismissed == 1)
        #expect(model.password.isEmpty)
    }
}

// MARK: Reopen

/// Stands in for the session's read, which only a real database can satisfy: records the sources
/// read, and fails with the errors queued in `failures`, one per read
@MainActor final class FakeReads {
    var ids: [Id] = []
    var failures: [any Error] = []
}

/// A Keychain whose listing was edited by someone else: it lists the login as `disable`, while
/// the secret still hands the password out for `verify-full` only, as the real store does
nonisolated final class ListedLooser: CredentialStore {
    let saved: DatabaseLogin
    let secret: Password

    init(saved: DatabaseLogin, password: Password) {
        self.saved = saved
        secret = password
    }

    func save(_ password: Password, for login: DatabaseLogin) throws {
        Issue.record("Nothing is saved in this test")
    }

    func password(for login: DatabaseLogin) throws -> Password? {
        login.sslMode.isAtLeast(saved.sslMode) ? secret : nil
    }

    func logins(host: String, port: Int, database: String) throws -> [DatabaseLogin] {
        var listed = saved
        listed.sslMode = .disable
        return [listed]
    }

    func delete(_ login: DatabaseLogin) throws {}
}

@MainActor @Suite struct DatabaseReopenTests {
    let session = WorkbookSession()
    let store = MemoryCredentialStore()

    /// A web workbook with two sources on server `warehouse`, database `sales`
    init() throws {
        session.load(try Fixtures.workbook("everything-server"))
    }

    /// With `reads`, tables are read by the fake; without, by the session, through the fake
    /// service's closed connections, so every read fails
    func databases(
        _ service: FakeDatabases, reads: FakeReads? = nil,
        show: @escaping (ConnectModel) -> Bool
    ) -> DatabaseSources {
        let databases = DatabaseSources(session: session) { nil }
        databases.store = store
        databases.service = service
        databases.show = show
        databases.hide = {}
        databases.openElsewhere = { _, _ in Issue.record("No new window in a test") }
        if let reads {
            databases.attach = { _, id, _ in
                reads.ids.append(id)
                if !reads.failures.isEmpty { throw reads.failures.removeFirst() }
            }
        }
        return databases
    }

    /// `warehouse` is a host elsewhere, so `verify-full` is its standard mode
    func login(_ user: String, ssl: SSLMode = .verifyFull) -> DatabaseLogin {
        DatabaseLogin(host: "warehouse", port: 5432, database: "sales", user: user, sslMode: ssl)
    }

    @Test func `one saved login for the server and database connects without asking`() async throws
    {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let service = FakeDatabases()
        let reads = FakeReads()
        var shown = 0
        let databases = databases(service, reads: reads) { _ in
            shown += 1
            return true
        }

        await databases.reconnect("extract")
        databases.showWaiting()
        #expect(
            service.attempts == [
                .init(login: login("reader"), password: Password("saved-secret-7"))
            ])
        #expect(reads.ids == ["extract"])
        #expect(shown == 0)
        #expect(databases.waiting.isEmpty)
        #expect(databases.isConnected("extract"))

        // The other source on the same database reads through the same connection
        await databases.reconnect("warehouse")
        #expect(service.attempts.count == 1)
        #expect(reads.ids == ["extract", "warehouse"])
    }

    @Test func `a login saved with a looser SSL mode than the host's asks first`() async throws {
        try store.save(Password("saved-secret-7"), for: login("reader", ssl: .require))
        let service = FakeDatabases()
        var shown: [ConnectModel] = []
        let databases = databases(service, reads: FakeReads()) {
            shown.append($0)
            return true
        }

        await databases.reconnect("extract")
        #expect(service.attempts.isEmpty)
        databases.showWaiting()
        let sheet = try #require(shown.first)
        #expect(sheet.user == "reader")
        #expect(sheet.sslMode == .require)
        #expect(sheet.usesSavedPassword)
        // A looser mode still: the saved password stays home, and has to be typed
        sheet.sslMode = .disable
        #expect(!sheet.usesSavedPassword)
        sheet.submit()
        await sheet.settled()
        #expect(service.attempts.last?.password == Password(""))
        // Remember was on, but an empty password replaces nothing
        #expect(
            try store.password(for: login("reader", ssl: .require)) == Password("saved-secret-7"))
    }

    @Test func `a saved login whose listed SSL mode was changed behind the app's back is typed`()
        async throws
    {
        // The comment says `disable`; the secret, which decides, says `verify-full`
        let store = ListedLooser(saved: login("reader"), password: Password("saved-secret-7"))
        let service = FakeDatabases()
        let databases = DatabaseSources(session: session) { nil }
        databases.store = store
        databases.service = service
        var shown: [ConnectModel] = []
        databases.show = {
            shown.append($0)
            return true
        }
        databases.hide = {}

        await databases.reconnect("extract")
        databases.showWaiting()
        let sheet = try #require(shown.first)
        #expect(sheet.sslMode == .disable)
        #expect(sheet.usesSavedPassword)
        sheet.submit()
        await sheet.settled()
        #expect(service.attempts.isEmpty)
        #expect(sheet.error == "Type the password: the saved one is kept for another SSL mode")
    }

    @Test func `no saved login shows the sheet, with the workbook's server filled in`() async throws
    {
        let service = FakeDatabases()
        var shown: [ConnectModel] = []
        let databases = databases(service) {
            shown.append($0)
            return true
        }

        await databases.reconnect("extract")
        #expect(service.attempts.isEmpty)
        #expect(databases.waiting.map(\.dataSourceId) == ["extract"])
        databases.showWaiting()
        let sheet = try #require(shown.first)
        #expect(sheet.purpose == .reconnect("extract", name: "Extract"))
        #expect(sheet.serverIsFixed)
        #expect([sheet.host, sheet.port, sheet.database] == ["warehouse", "5432", "sales"])
        #expect(sheet.user.isEmpty)
        #expect(databases.sheet === sheet)
        #expect(databases.waiting.isEmpty)
    }

    @Test func `several saved logins show the sheet, and the chosen one reads the table`()
        async throws
    {
        try store.save(Password("a"), for: login("analyst"))
        try store.save(Password("b"), for: login("reader"))
        let service = FakeDatabases()
        let reads = FakeReads()
        var shown: [ConnectModel] = []
        let databases = databases(service, reads: reads) {
            shown.append($0)
            return true
        }

        await databases.reconnect("extract")
        databases.showWaiting()
        #expect(service.attempts.isEmpty)
        let sheet = try #require(shown.first)
        #expect(sheet.savedLogins.map(\.user) == ["analyst", "reader"])
        #expect(sheet.user.isEmpty)

        // Choosing one signs in with its saved password, which the sheet never shows
        sheet.choose(login("reader"))
        #expect(sheet.usesSavedPassword)
        #expect(sheet.password.isEmpty)
        sheet.submit()
        await sheet.settled()
        #expect(service.attempts.last == .init(login: login("reader"), password: Password("b")))
        #expect(reads.ids == ["extract"])
        #expect(databases.sheet == nil)
        #expect(databases.isConnected("extract"))
    }

    @Test func `a saved login that's refused shows the sheet with the login and why`() async throws
    {
        try store.save(Password("old-secret"), for: login("reader"))
        let service = FakeDatabases(
            refuse: DatabaseError(.connectFailed, "Postgres rejected the user name or password"))
        var shown: [ConnectModel] = []
        let databases = databases(service) {
            shown.append($0)
            return true
        }

        await databases.reconnect("extract")
        databases.showWaiting()
        let sheet = try #require(shown.first)
        #expect(sheet.user == "reader")
        #expect(sheet.sslMode == .verifyFull)
        #expect(sheet.error == "Postgres rejected the user name or password")
    }

    @Test func `the sheet waits for a window, then shows one source at a time`() async throws {
        let service = FakeDatabases()
        var window = false
        var shown: [ConnectModel] = []
        let databases = databases(service) { model in
            guard window else { return false }
            shown.append(model)
            return true
        }

        await databases.reconnect("warehouse")
        await databases.reconnect("extract")
        databases.showWaiting()
        #expect(shown.isEmpty)
        #expect(databases.waiting.count == 2)

        window = true
        databases.showWaiting()
        #expect(shown.count == 1)
        #expect(databases.waiting.map(\.dataSourceId) == ["extract"])
        shown[0].cancel()
        #expect(shown.count == 2)
        #expect(databases.waiting.isEmpty)
    }

    @Test func `Refresh reads a database source again through the connection that worked`()
        async throws
    {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let service = FakeDatabases()
        let reads = FakeReads()
        let databases = databases(service, reads: reads) { _ in true }
        await databases.refresh("extract")
        await databases.refresh("extract")
        #expect(service.attempts.count == 1)
        #expect(reads.ids == ["extract", "extract"])
    }

    @Test func `a connection that stops working is dropped, and Refresh signs in again`()
        async throws
    {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let service = FakeDatabases()
        let reads = FakeReads()
        let databases = databases(service, reads: reads) { _ in true }
        await databases.refresh("extract")
        reads.failures = [DatabaseError(.connectFailed, "Lost the connection to the database")]
        await databases.refresh("extract")
        #expect(service.attempts.count == 2)
        #expect(reads.ids == ["extract", "extract", "extract"])
        #expect(databases.isConnected("extract"))
    }

    @Test func `a connection whose read fails is not kept`() async throws {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let service = FakeDatabases()
        let databases = databases(service) { _ in true }
        // The session reads through the fake's closed connection, which fails, on its sheets
        await databases.refresh("extract")
        await databases.refresh("extract")
        #expect(service.attempts.count == 2)
        #expect(!databases.isConnected("extract"))
        guard case .failed(_, let message) = session.dataStatus else {
            Issue.record("Expected the read to fail")
            return
        }
        #expect(message == "This connection is closed. Connect again.")
    }

    @Test func `a source whose table is already read is left alone on reopen`() async throws {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let service = FakeDatabases()
        let reads = FakeReads()
        let databases = databases(service, reads: reads) { _ in true }
        // Rows for the source, without a database: a CSV, by way of Parquet
        let other = WorkbookSession()
        try await other.openDataFile(Fixtures.url("fixtures/orders.csv"))
        let parquet = try await other.exportParquet(
            try #require(other.workbook.dataSources.first).id)
        try await session.attachEmbedded(parquet, to: "extract")
        #expect(session.dataGeneration(of: "extract") != nil)

        await databases.reconnect("extract")
        #expect(service.attempts.isEmpty)
        #expect(reads.ids.isEmpty)
        // Refresh reads it all the same
        await databases.refresh("extract")
        #expect(reads.ids == ["extract"])
    }

    @Test func `closing the document stops a read and keeps no connection`() async throws {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let service = FakeDatabases()
        let databases = databases(service) { _ in true }
        var started = false
        databases.attach = { _, _, _ in
            started = true
            try await Task.sleep(for: .seconds(30))
        }
        let refresh = Task { await databases.refresh("extract") }
        while !started { await Task.yield() }
        let closed = ContinuousClock.now
        databases.closeAll()
        await refresh.value
        #expect(ContinuousClock.now - closed < .seconds(5))
        #expect(!databases.isConnected("extract"))
        // Nothing new starts once the document is closed
        await databases.reconnect("warehouse")
        #expect(service.attempts.count == 1)
    }

    @Test func `a read that ends as the document closes keeps no connection`() async throws {
        try store.save(Password("saved-secret-7"), for: login("reader"))
        let databases = databases(FakeDatabases()) { _ in true }
        // The read finishes, but the document closed while it ran
        databases.attach = { [weak databases] _, _, _ in databases?.closeAll() }
        await databases.refresh("extract")
        #expect(!databases.isConnected("extract"))
    }

    @Test func `once one sheet signs in, the other source on its database reads too`()
        async throws
    {
        let service = FakeDatabases()
        let reads = FakeReads()
        var shown: [ConnectModel] = []
        let databases = databases(service, reads: reads) {
            shown.append($0)
            return true
        }
        await databases.reconnect("warehouse")
        await databases.reconnect("extract")
        databases.showWaiting()
        let sheet = try #require(shown.first)
        sheet.user = "reader"
        sheet.password = "typed-secret-41"
        sheet.submit()
        await sheet.settled()
        // The second source reads through the same connection, after the first
        let deadline = ContinuousClock.now + .seconds(5)
        while reads.ids.count < 2, ContinuousClock.now < deadline { await Task.yield() }
        #expect(reads.ids == ["warehouse", "extract"])
        #expect(shown.count == 1)
        #expect(service.attempts.count == 1)
    }

    @Test func `Connect to Data opens the picked table in an empty workbook`() async throws {
        let empty = WorkbookSession()
        let databases = DatabaseSources(session: empty) { nil }
        databases.store = store
        databases.service = FakeDatabases(tables: catalog)
        var shown: [ConnectModel] = []
        databases.show = {
            shown.append($0)
            return true
        }
        databases.hide = {}
        var opened: [DatabaseTableRequest] = []
        databases.openTable = { request, _, _ in opened.append(request) }

        databases.connect()
        let sheet = try #require(shown.first)
        sheet.host = "db.example.test"
        sheet.database = "sales"
        sheet.user = "reader"
        sheet.password = "typed-secret-41"
        sheet.submit()
        await sheet.settled()
        sheet.submit()
        await sheet.settled()
        #expect(opened == [DatabaseTableRequest(schema: "public", table: "orders")])
        #expect(databases.sheet == nil)
    }
}

// MARK: A revert

@MainActor @Suite struct DatabaseRevertTests {
    @Test func `a revert keeps a table only for a source read the same way`() throws {
        let before = try Fixtures.workbook("everything-server")
        var after = before
        // `extract` now names a file: the rows read from the database must not stay under it
        after.dataSources[1].connection = .file(
            FileConnection(fileName: "orders.csv", format: .csv, embedded: false))
        #expect(after.dataSources[1].id == "extract")
        #expect(WorkbookDocument.readTheSameWay(before, before) == ["warehouse", "extract"])
        #expect(WorkbookDocument.readTheSameWay(before, after) == ["warehouse"])
        // Another table on the same server is another read too
        var moved = before
        if case .server(var server) = moved.dataSources[0].connection {
            server.table = "public.returns"
            moved.dataSources[0].connection = .server(server)
        }
        #expect(WorkbookDocument.readTheSameWay(before, moved) == ["extract"])
    }
}

// MARK: A source id that differs only in case

@MainActor @Suite struct DatabaseTableNameTests {
    @Test func `a database table never lands in another source's table`() async throws {
        // DuckDB folds `ds_EXTRACT` into `ds_extract`: reading it would overwrite `extract`, whose
        // data a .dmwx may pack
        var workbook = try Fixtures.workbook("everything-server")
        var twin = try #require(workbook.dataSources.first { $0.id == "extract" })
        twin.id = "EXTRACT"
        workbook.dataSources.append(twin)
        let session = WorkbookSession()
        session.load(workbook)
        let login = DatabaseLogin(
            host: "warehouse", database: "sales", user: "reader", sslMode: .verifyFull)
        let database = try DatabaseConnection(login, password: Password("pw"), limits: .standard)
        await database.close()

        await #expect(throws: DatabaseError.self) {
            try await session.attachDatabaseTable(from: database, to: "EXTRACT")
        }
        guard case .failed(_, let message) = session.dataStatus else {
            Issue.record("Expected the read to be refused")
            return
        }
        #expect(message.contains("only in letter case"))
    }
}

// MARK: The workbook, the package and where the password may go

@MainActor @Suite(.serialized) struct DatabaseWorkbookTests {
    var webWorkbook: Data {
        get throws {
            try Data(contentsOf: Fixtures.url("fixtures/spec/valid/everything-server.dmw"))
        }
    }

    func document() -> WorkbookDocument {
        let document = WorkbookDocument()
        document.databases.store = MemoryCredentialStore()
        document.databases.service = FakeDatabases()
        return document
    }

    @Test func `a workbook the web saved with a database source opens, and saves the same`()
        async throws
    {
        let document = document()
        try document.read(from: try webWorkbook, ofType: UTType.workbook.identifier)
        await document.settled()
        let original = try Fixtures.workbook("everything-server")
        #expect(document.session.workbook == original)
        // No login saved: both sources wait for the sheet, and the workbook still opens
        #expect(document.databases.waiting.map(\.dataSourceId) == ["warehouse", "extract"])
        let saved = try document.data(ofType: UTType.workbook.identifier)
        #expect(openWorkbook(data: saved).workbook == original)
        document.close()
    }

    @Test func `a database extract is never packed into a .dmwx`() async throws {
        let document = document()
        try document.read(from: try webWorkbook, ofType: UTType.workbook.identifier)
        await document.settled()
        #expect(embeddedSources(withEmbeddedData(document.session.workbook)).isEmpty)
        guard
            case .package(let workbook, let data, _) = try await document.makeSnapshot(
                ofType: UTType.packagedWorkbook.identifier)
        else {
            Issue.record("Expected a package")
            return
        }
        #expect(data.isEmpty)
        for source in workbook.dataSources {
            guard case .server = source.connection else {
                Issue.record("\(source.id) is no longer a database source")
                continue
            }
        }
        document.close()
    }

    @Test func `the password goes to the store and nowhere else`() async throws {
        let secret = "pw-\(UUID().uuidString)"
        let store = MemoryCredentialStore()
        let model = ConnectModel(
            purpose: .open, service: FakeDatabases(tables: catalog), store: store
        ) {
            _, _, _ in
        }
        model.host = "db.example.test"
        model.database = "sales"
        model.user = "reader"
        model.password = secret
        model.submit()
        await model.settled()

        #expect(store.allPasswords == [Password(secret)])
        #expect(model.password.isEmpty)
        // Not in the sheet's state, nor in the login it signed in with
        var dumped = ""
        dump(model, to: &dumped)
        dump(model.login, to: &dumped)
        #expect(!dumped.contains(secret))
        #expect(!"\(Password(secret))".contains(secret))
    }

    @Test func `a workbook read through a database keeps no login`() async throws {
        let secret = "pw-\(UUID().uuidString)"
        let document = document()
        try document.read(from: try webWorkbook, ofType: UTType.workbook.identifier)
        await document.settled()
        let reads = FakeReads()
        document.databases.attach = { _, id, _ in reads.ids.append(id) }
        var shown: [ConnectModel] = []
        document.databases.show = {
            shown.append($0)
            return true
        }
        document.databases.hide = {}
        document.databases.showWaiting()
        let sheet = try #require(shown.first)
        sheet.user = "reader"
        sheet.password = secret
        sheet.submit()
        await sheet.settled()
        #expect(reads.ids.first == "warehouse")

        // The workbook names the server, the database and the table, and nothing else
        let saved = try document.data(ofType: UTType.workbook.identifier)
        #expect(saved.range(of: Data(secret.utf8)) == nil)
        #expect(saved.range(of: Data("reader".utf8)) == nil)
        document.close()
    }
}

// MARK: The sandbox

@Suite struct EntitlementTests {
    @Test func `the app asks for outgoing connections and nothing more`() throws {
        let url = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../App/DiagramMaker.entitlements").standardized
        let plist = try PropertyListSerialization.propertyList(
            from: Data(contentsOf: url), format: nil)
        let entitlements = try #require(plist as? [String: Bool])
        // Postgres is the one network use (#104): no server socket, no other door out
        #expect(
            entitlements == [
                "com.apple.security.app-sandbox": true,
                "com.apple.security.files.user-selected.read-write": true,
                "com.apple.security.files.bookmarks.app-scope": true,
                "com.apple.security.network.client": true,
            ])
    }
}

// MARK: The menu rows

@MainActor @Suite struct DatabaseMenuTests {
    @Test func `Connect to Data is wired, and Refresh is for a database source only`() throws {
        let connect = try #require(CommandTable.row(.connectToData))
        let refresh = try #require(CommandTable.row(.refreshDataSource))
        #expect(!connect.isPlaceholder)
        #expect(!refresh.isPlaceholder)
        #expect(refresh.key == "r")
        #expect(refresh.modifiers == .command)
        #expect(!connect.isEnabled(CommandContext(session: nil)))
        #expect(!refresh.isEnabled(CommandContext(session: nil)))

        let files = WorkbookSession()
        files.load(SampleWorkbook.workbook)
        #expect(connect.isEnabled(CommandContext(session: files)))
        #expect(!refresh.isEnabled(CommandContext(session: files)))

        let database = WorkbookSession()
        database.load(try Fixtures.workbook("everything-server"))
        #expect(refresh.isEnabled(CommandContext(session: database)))
    }
}
