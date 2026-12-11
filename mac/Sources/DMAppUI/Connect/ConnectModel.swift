import DMPostgres
import DMQuery
import DMSession
import DMSpec
import Foundation
import Observation

// The connect sheet's state and rules (port of ConnectServerDialog.tsx, web #32), with no view
// in it, so the tests drive it directly. Two steps: the login, then a table. A workbook that
// needs a login for one of its sources skips the second step: its table is already chosen.
//
// The password lives in `password` while it is typed and for as long as the sign-in takes. Once
// the database has accepted it, it goes to the credential store (the Keychain) and the field is
// cleared. It is never written anywhere else.

@Observable
public final class ConnectModel {
    public enum Purpose: Equatable {
        /// File › Connect to Data: pick a table and open a workbook on it
        case open
        /// A source of this workbook needs a login. Its server and database come from the
        /// workbook and can't be changed here; its name is for the title.
        case reconnect(Id, name: String)
    }

    public enum Step: Equatable {
        case login
        case table
    }

    public enum Activity: Equatable {
        case connecting
        case listingTables
        /// Reading the table into DuckDB, with the rows read so far
        case reading(rows: Int)
    }

    public let purpose: Purpose

    // MARK: The login

    public var host = "localhost"
    public var port = "5432"
    public var database = ""
    public var user = ""
    /// Cleared as soon as the database accepts it
    public var password = ""
    /// Save the password in the Keychain, so the workbook reconnects on its own next time
    public var remember = true
    /// Until the user picks a mode: `verify-full`, except on this machine
    private var sslChoice: SSLMode?
    /// The server and database come from the workbook
    public let serverIsFixed: Bool
    /// The logins the Keychain has for this server and database (reconnect only): choosing one
    /// signs in with its saved password
    public let savedLogins: [DatabaseLogin]

    public var sslMode: SSLMode {
        get { sslChoice ?? .standard(forHost: host) }
        set { sslChoice = newValue }
    }

    // MARK: The table

    /// Every table the login may read, in every schema
    public private(set) var tables: [CatalogTable] = []
    public var schema = ""
    public var tableId: CatalogTable.ID?
    /// The first rows only; empty for the whole table
    public var rowLimit = ""

    public var schemas: [String] {
        var seen = Set<String>()
        return tables.map(\.schema).filter { seen.insert($0).inserted }
    }

    public var tablesInSchema: [CatalogTable] { tables.filter { $0.schema == schema } }

    // MARK: Progress

    public private(set) var step: Step = .login
    public private(set) var activity: Activity?
    /// What went wrong last, in words that repeat nothing typed
    public private(set) var error: String?

    @ObservationIgnored private let service: any DatabaseService
    @ObservationIgnored private let store: any CredentialStore
    /// What to do with the connection: read the picked table (open), or the workbook's (nil)
    @ObservationIgnored private let finish:
        (DatabaseConnection, DatabaseTableRequest?, @escaping @Sendable (Int) -> Void) async throws
            -> Void
    /// Closes the sheet. The owner sets it.
    @ObservationIgnored public var dismiss: () -> Void = {}
    /// Signed in, not handed over yet: closed if the sheet is
    @ObservationIgnored private var connection: DatabaseConnection?
    @ObservationIgnored private var work: Task<Void, Never>?

    public init(
        purpose: Purpose, service: any DatabaseService, store: any CredentialStore,
        finish:
            @escaping (DatabaseConnection, DatabaseTableRequest?, @escaping @Sendable (Int) -> Void)
            async throws -> Void
    ) {
        self.purpose = purpose
        self.service = service
        self.store = store
        self.finish = finish
        serverIsFixed = false
        savedLogins = []
    }

    /// For a workbook's source: its server and database, the saved logins for them, and the one
    /// that was tried, if one was (with why it failed)
    public init(
        reconnecting id: Id, name: String, host: String, port: Int, database: String,
        savedLogins: [DatabaseLogin], tried: DatabaseLogin? = nil, error: String? = nil,
        service: any DatabaseService, store: any CredentialStore,
        finish:
            @escaping (DatabaseConnection, DatabaseTableRequest?, @escaping @Sendable (Int) -> Void)
            async throws -> Void
    ) {
        purpose = .reconnect(id, name: name)
        self.service = service
        self.store = store
        self.finish = finish
        serverIsFixed = true
        self.savedLogins = savedLogins
        self.host = host
        self.port = String(port)
        self.database = database
        self.error = error
        if let login = tried ?? (savedLogins.count == 1 ? savedLogins.first : nil) {
            user = login.user
            sslChoice = login.sslMode
        }
    }

    // MARK: Rules

    /// Why the primary button can't be pressed yet, as the web dialog says it; nil when it can
    public var problem: String? {
        switch step {
        case .login:
            if host.trimmed.isEmpty { return "Enter the database host" }
            if portNumber == nil { return "The port must be a number from 1 to 65535" }
            if database.trimmed.isEmpty { return "Enter the database name" }
            if user.trimmed.isEmpty { return "Enter the user name" }
        case .table:
            if selectedTable == nil { return "Pick a table" }
            if !rowLimit.trimmed.isEmpty, rowLimitNumber == nil {
                return "The row limit must be a whole number above 0"
            }
        }
        return nil
    }

    public var canSubmit: Bool { problem == nil && activity == nil }

    public var submitTitle: String { step == .login ? "Connect" : "Open" }

    /// Whether the user picked a saved login, so an empty password field means its saved one.
    /// Only with the SSL mode it was saved with, or a stricter one: a saved password never
    /// travels less protected than it was saved (the web's rule).
    public var usesSavedPassword: Bool {
        savedLogins.contains { $0.user == user.trimmed && sslMode.isAtLeast($0.sslMode) }
    }

    var portNumber: Int? {
        guard let number = Int(port.trimmed), (1...65535).contains(number) else { return nil }
        return number
    }

    var rowLimitNumber: Int? {
        guard let number = Int(rowLimit.trimmed), number > 0 else { return nil }
        return number
    }

    public var selectedTable: CatalogTable? {
        tables.first { $0.id == tableId && $0.schema == schema }
    }

    /// The login as typed: trimmed, with the SSL mode in force
    var login: DatabaseLogin? {
        guard let portNumber else { return nil }
        return DatabaseLogin(
            host: host.trimmed, port: portNumber, database: database.trimmed, user: user.trimmed,
            sslMode: sslMode)
    }

    /// Picks a saved login: its user and SSL mode, and its saved password
    public func choose(_ saved: DatabaseLogin) {
        user = saved.user
        sslChoice = saved.sslMode
        password = ""
    }

    public func selectSchema(_ name: String) {
        schema = name
        tableId = tablesInSchema.first?.id
    }

    // MARK: Actions

    /// Return: Connect on the first step, Open on the second
    public func submit() {
        guard canSubmit else { return }
        switch step {
        case .login: connect()
        case .table: openTable()
        }
    }

    /// Stops what is running; with nothing running, closes the sheet
    public func cancel() {
        if let work, activity != nil {
            work.cancel()
            return
        }
        close()
    }

    /// Waits for what is running. For tests.
    func settled() async {
        await work?.value
    }

    /// Closes the sheet and the connection, if nobody took it
    func close() {
        work?.cancel()
        password = ""
        if let connection {
            self.connection = nil
            Task { await connection.close() }
        }
        dismiss()
    }

    private func connect() {
        guard let login else { return }
        error = nil
        activity = .connecting
        // Connect again after a failed read: the last connection goes
        if let previous = connection {
            connection = nil
            Task { await previous.close() }
        }
        work = Task {
            do {
                let secret = try secret(for: login)
                let database = try await service.open(login, password: secret)
                guard !Task.isCancelled else {
                    await database.close()
                    throw CancellationError()
                }
                connection = database
                password = ""
                // An empty password (a server that trusts this machine) is nothing to keep, and
                // mustn't replace one saved before
                if remember, !secret.isEmpty {
                    // The connection works either way; reopening the workbook will ask again
                    do { try store.save(secret, for: login) } catch {
                        self.error = Self.message(error)
                    }
                }
                switch purpose {
                case .open:
                    activity = .listingTables
                    tables = try await service.tables(in: database)
                    selectSchema(schemas.contains("public") ? "public" : schemas.first ?? "")
                    step = .table
                    activity = nil
                case .reconnect:
                    try await read(nil, from: database)
                }
            } catch {
                failed(error)
            }
        }
    }

    private func openTable() {
        guard let connection, let table = selectedTable else { return }
        error = nil
        let request = DatabaseTableRequest(
            schema: table.schema, table: table.name, rowLimit: rowLimitNumber)
        // Busy from this frame on, so a second Open can't start a second read
        activity = .reading(rows: 0)
        work = Task {
            do {
                try await read(request, from: connection)
            } catch {
                failed(error)
            }
        }
    }

    /// Hands the connection over to read the table, then closes the sheet
    private func read(_ request: DatabaseTableRequest?, from database: DatabaseConnection)
        async throws
    {
        activity = .reading(rows: 0)
        let progress: @Sendable (Int) -> Void = { [weak self] rows in
            Task { @MainActor in
                guard case .reading = self?.activity else { return }
                self?.activity = .reading(rows: rows)
            }
        }
        try await finish(database, request, progress)
        // The owner keeps it now
        connection = nil
        activity = nil
        dismiss()
    }

    /// The password to sign in with: what was typed, else the saved one of a saved login. The
    /// store has the last word on the SSL mode, so a login whose listed mode was changed
    /// behind the app's back gets nothing, and the password has to be typed.
    private func secret(for login: DatabaseLogin) throws -> Password {
        guard password.isEmpty, usesSavedPassword else { return Password(password) }
        guard let saved = try store.password(for: login) else {
            throw DatabaseError(
                .credentials, "Type the password: the saved one is kept for another SSL mode")
        }
        return saved
    }

    private func failed(_ error: any Error) {
        activity = nil
        guard !(error is CancellationError) else { return }
        self.error = Self.message(error)
    }

    /// A `DatabaseError` says what failed in its own words, and DuckDB's and the session's
    /// messages hold nothing typed. Anything else gets a fixed sentence: its text could.
    static func message(_ error: any Error) -> String {
        switch error {
        case let error as DatabaseError: error.message
        case let error as SessionError: error.errorDescription ?? "Another table is still opening"
        case let error as DuckDBError: error.description
        default: "The table couldn't be read"
        }
    }
}

extension String {
    fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
