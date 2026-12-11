import AppKit
import DMPostgres
import DMSession
import DMSpec
import SwiftUI

// One document's databases (architecture §6.3): the connections it signed in with, the connect
// sheet, and the rule for a workbook that comes back from disk. The workbook stores only
// `{ kind: 'server', server, database, table, mode }`, so on reopen the Keychain is asked for the
// logins it has for that server and database:
// - exactly one, saved with the host's standard SSL mode or a stricter one: sign in with it
//   without asking;
// - none, several, one saved with a looser mode, or one that no longer works: show the sheet,
//   with the server filled in.
// A sheet waits for a window: a workbook read from disk has none yet when its data starts loading.
//
// The session reads one table at a time, so every sign-in and read here goes through one queue:
// a Refresh pressed while the workbook is still reconnecting waits for it instead of racing it.
// A connection is kept only once a read through it worked, and dropped when it stops working.

public final class DatabaseSources {
    let session: WorkbookSession
    /// Where passwords go. The Keychain in the app; a fake in the tests.
    public var store: any CredentialStore = KeychainCredentialStore()
    public var service: any DatabaseService = PostgresService()
    /// Shows the sheet, and says whether it could: there may be no window yet. The document
    /// shows it on its window; tests record it.
    public var show: (ConnectModel) -> Bool
    public var hide: () -> Void
    /// Opens a table in a new window, for a workbook that has data of its own
    public var openElsewhere: (DatabaseConnection, DatabaseTableRequest) -> Void
    /// Reads a source's table through a connection, and opens a new workbook on a table: the
    /// session's. Tests stand in, since only a real database hands out a working connection.
    var attach: (DatabaseConnection, Id, (@Sendable (Int) -> Void)?) async throws -> Void
    var openTable:
        (DatabaseTableRequest, DatabaseConnection, (@Sendable (Int) -> Void)?) async throws -> Void

    /// The sheet on screen
    public private(set) var sheet: ConnectModel?
    /// Sources that need a login, first in line first, each shown once a sheet can be
    public private(set) var waiting: [WaitingLogin] = []
    /// Signed-in databases whose last read worked, by the workbook's server and database
    private var connections: [String: DatabaseConnection] = [:]
    /// The last sign-in or read in the queue
    private var queue: Task<Void, Never>?
    /// Every sign-in and read queued or running, to stop when the document closes
    private var running: [UUID: Task<Void, any Error>] = [:]
    /// The document closed: nothing new starts, and no connection is kept
    private var isClosed = false

    public struct WaitingLogin: Equatable {
        public var dataSourceId: Id
        /// The saved login that was tried and refused, if one was
        public var tried: DatabaseLogin?
        public var error: String?
    }

    public init(session: WorkbookSession, window: @escaping () -> NSWindow?) {
        self.session = session
        let presenter = SheetPresenter(window: window)
        show = { presenter.show($0) }
        hide = { presenter.hide() }
        attach = { database, id, rows in
            try await session.attachDatabaseTable(from: database, to: id, onRows: rows)
        }
        openTable = { request, database, rows in
            try await session.openDatabaseTable(request, from: database, onRows: rows)
        }
        openElsewhere = { database, request in
            let controller = NSDocumentController.shared
            guard
                let document = try? controller.openUntitledDocumentAndDisplay(true)
                    as? WorkbookDocument
            else {
                Task { await database.close() }
                return
            }
            Task {
                do {
                    try await document.session.openDatabaseTable(request, from: database)
                    document.databases.adopt(database)
                } catch {
                    // The new window shows why; the connection goes
                    await database.close()
                }
            }
        }
    }

    // MARK: Connect to Data

    /// File › Connect to Data: the sheet, for a table to open
    public func connect() {
        guard sheet == nil else { return }
        let model = ConnectModel(purpose: .open, service: service, store: store) {
            [weak self] database, request, progress in
            guard let self, let request else { return }
            try await self.open(request, from: database, progress: progress)
        }
        present(model)
    }

    /// A new workbook on the table in this window when it is empty, else in a new one, so
    /// nothing the user built is replaced (as a data file does)
    private func open(
        _ request: DatabaseTableRequest, from database: DatabaseConnection,
        progress: @escaping @Sendable (Int) -> Void
    ) async throws {
        guard session.workbook.dataSources.isEmpty else {
            openElsewhere(database, request)
            return
        }
        try await serially {
            try await self.openTable(request, database, progress)
            self.adopt(database)
        }
    }

    // MARK: Reopen and refresh

    /// A source of a workbook read from disk: signs in with its one saved login, or waits for
    /// the sheet. A source whose table is already read (a revert) is left as it is. Failures to
    /// read the table show on its sheets, through the session.
    public func reconnect(_ dataSourceId: Id) async {
        guard session.dataGeneration(of: dataSourceId) == nil else { return }
        try? await serially { await self.signInAndRead(dataSourceId) }
    }

    /// Data › Refresh Data Source: reads a database source again, signing in first if needed
    public func refresh(_ dataSourceId: Id) async {
        try? await serially { await self.signInAndRead(dataSourceId) }
        showWaiting()
    }

    /// The reconnect rule, in the queue
    private func signInAndRead(_ dataSourceId: Id) async {
        guard let (server, host, port) = address(of: dataSourceId) else { return }
        let key = Self.key(server)
        if let database = connections[key] {
            do {
                try await attach(database, dataSourceId, nil)
                return
            } catch let error as DatabaseError where error.code == .connectFailed {
                // Closed, restarted, or the password changed: sign in again below
                connections[key] = nil
                Task { await database.close() }
            } catch {
                return
            }
        }
        // Without asking only with the host's standard SSL mode or a stricter one: a workbook
        // anyone can send must not make a saved password travel unverified
        let saved = savedLogins(host: host, port: port, database: server.database.string)
        guard saved.count == 1, let login = saved.first,
            login.sslMode.isAtLeast(.standard(forHost: host))
        else {
            ask(WaitingLogin(dataSourceId: dataSourceId))
            return
        }
        let database: DatabaseConnection
        do {
            guard let password = try store.password(for: login) else {
                ask(WaitingLogin(dataSourceId: dataSourceId))
                return
            }
            database = try await service.open(login, password: password)
        } catch is CancellationError {
            return
        } catch {
            // The password changed, the server moved: the sheet, with the login and why
            let message = ConnectModel.message(error)
            ask(WaitingLogin(dataSourceId: dataSourceId, tried: login, error: message))
            return
        }
        do {
            try await attach(database, dataSourceId, nil)
            adopt(database, as: server)
            waiting.removeAll { $0.dataSourceId == dataSourceId }
        } catch {
            await database.close()
        }
    }

    /// Shows the sheet for the next source that waits for a login, now that there may be a
    /// window. The sources whose database another one signed in to in the meantime just read,
    /// one after the other.
    public func showWaiting() {
        var ready: [Id] = []
        while sheet == nil, let next = waiting.first {
            guard let (server, host, port) = address(of: next.dataSourceId) else {
                waiting.removeFirst()
                continue
            }
            if connections[Self.key(server)] != nil {
                waiting.removeFirst()
                ready.append(next.dataSourceId)
                continue
            }
            let name = findDataSource(session.workbook, next.dataSourceId)?.name.string ?? ""
            let model = ConnectModel(
                reconnecting: next.dataSourceId, name: name, host: host, port: port,
                database: server.database.string,
                savedLogins: savedLogins(host: host, port: port, database: server.database.string),
                tried: next.tried, error: next.error, service: service, store: store
            ) { [weak self] database, _, progress in
                guard let self else { return }
                try await self.serially {
                    try await self.attach(database, next.dataSourceId, progress)
                    self.adopt(database, as: server)
                }
            }
            guard present(model) else { break }
            waiting.removeFirst()
        }
        if !ready.isEmpty {
            Task {
                for id in ready {
                    try? await serially { await self.signInAndRead(id) }
                }
                // One whose connection dropped in the meantime may need a sheet after all
                showWaiting()
            }
        }
    }

    private func ask(_ login: WaitingLogin) {
        waiting.removeAll { $0.dataSourceId == login.dataSourceId }
        waiting.append(login)
    }

    // MARK: Connections

    /// Keeps a signed-in database for the sources on its server and database. One that was there
    /// before is closed.
    public func adopt(_ database: DatabaseConnection, as server: ServerConnection? = nil) {
        guard !isClosed else {
            Task { await database.close() }
            return
        }
        let key =
            server.map(Self.key)
            ?? Self.key(server: database.login.server, database: database.login.database)
        if let previous = connections[key], previous !== database {
            Task { await previous.close() }
        }
        connections[key] = database
    }

    /// Whether a source's database has a connection that worked
    func isConnected(_ dataSourceId: Id) -> Bool {
        guard let (server, _, _) = address(of: dataSourceId) else { return false }
        return connections[Self.key(server)] != nil
    }

    /// Closes every connection and the sheet. The document is closing.
    public func closeAll() {
        isClosed = true
        waiting = []
        for task in running.values { task.cancel() }
        sheet?.close()
        for database in connections.values { Task { await database.close() } }
        connections = [:]
    }

    // MARK: Helpers

    /// Runs `body` after every sign-in and read queued before it. Cancelling the caller, or
    /// closing the document, cancels `body`.
    private func serially(_ body: @escaping () async throws -> Void) async throws {
        guard !isClosed else { throw CancellationError() }
        let previous = queue
        let task = Task {
            await previous?.value
            try Task.checkCancellation()
            try await body()
        }
        let id = UUID()
        running[id] = task
        defer { running[id] = nil }
        queue = Task { _ = await task.result }
        try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    @discardableResult
    private func present(_ model: ConnectModel) -> Bool {
        model.dismiss = { [weak self, weak model] in
            guard let self, let model, self.sheet === model else { return }
            self.sheet = nil
            self.hide()
            self.showWaiting()
        }
        guard show(model) else { return false }
        sheet = model
        return true
    }

    /// The workbook's server connection of a source, and its host and port
    private func address(of dataSourceId: Id) -> (ServerConnection, String, Int)? {
        guard let source = findDataSource(session.workbook, dataSourceId),
            case .server(let server) = source.connection,
            let (host, port) = splitServer(server.server.string)
        else { return nil }
        return (server, host, port)
    }

    private func savedLogins(host: String, port: Int, database: String) -> [DatabaseLogin] {
        (try? store.logins(host: host, port: port, database: database)) ?? []
    }

    static func key(_ server: ServerConnection) -> String {
        key(server: server.server.string, database: server.database.string)
    }

    static func key(server: String, database: String) -> String { "\(server)\n\(database)" }
}

/// Shows the connect sheet on the document's window
private final class SheetPresenter {
    let window: () -> NSWindow?
    private var sheet: NSWindow?

    init(window: @escaping () -> NSWindow?) { self.window = window }

    func show(_ model: ConnectModel) -> Bool {
        guard sheet == nil, let window = window(), window.attachedSheet == nil else { return false }
        let hosting = NSHostingController(rootView: ConnectSheet(model: model))
        hosting.sizingOptions = .preferredContentSize
        let sheet = NSWindow(contentViewController: hosting)
        self.sheet = sheet
        window.beginSheet(sheet)
        return true
    }

    func hide() {
        guard let sheet else { return }
        self.sheet = nil
        sheet.sheetParent?.endSheet(sheet)
    }
}
