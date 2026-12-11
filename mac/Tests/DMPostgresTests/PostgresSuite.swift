import DMCore
import DMQuery
import DMSpec
import Foundation
import PostgresNIO
import Synchronization
import Testing

@testable import DMPostgres

// Against a real Postgres, as the read-only role the web tests make (server/test/pg.ts:
// `dm_reader`, public.orders, its slow and big views, and a secret table it may not see). Runs
// when DM_TEST_PG_HOST is set; the mac-postgres CI job starts Homebrew's Postgres and sets it up
// with the web's own `setUpDatabase()`. The logins come from the environment only.

enum TestDatabase {
    static let environment = ProcessInfo.processInfo.environment

    static var isAvailable: Bool {
        environment["DM_TEST_PG_HOST"] != nil && environment["DM_TEST_PG_READER_PASSWORD"] != nil
    }

    static var host: String { environment["DM_TEST_PG_HOST"] ?? "127.0.0.1" }
    static var port: Int { Int(environment["DM_TEST_PG_PORT"] ?? "") ?? 5432 }
    static var database: String { environment["DM_TEST_PG_DATABASE"] ?? "postgres" }

    static func reader(ssl: SSLMode = .prefer) -> DatabaseLogin {
        DatabaseLogin(host: host, port: port, database: database, user: "dm_reader", sslMode: ssl)
    }

    static var readerPassword: Password {
        Password(environment["DM_TEST_PG_READER_PASSWORD"] ?? "")
    }

    static var admin: DatabaseLogin {
        DatabaseLogin(
            host: host, port: port, database: database,
            user: environment["DM_TEST_PG_USER"] ?? "postgres", sslMode: .prefer)
    }

    static var adminPassword: Password { Password(environment["DM_TEST_PG_PASSWORD"] ?? "") }

    static func connect(limits: PostgresLimits = .standard) async throws -> DatabaseConnection {
        try await DatabaseConnection.open(reader(), password: readerPassword, limits: limits)
    }

    /// Rows in orders.csv, the fixture the web setup loads
    static var orderRows: Int {
        let csv = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../fixtures/orders.csv").standardized
        let text = (try? String(contentsOf: csv, encoding: .utf8)) ?? ""
        return text.split(whereSeparator: \.isNewline).count - 1
    }

    /// Rows of one table, read as the admin (read-only too)
    static func adminCount(_ table: String) async throws -> Int {
        let admin = try await DatabaseConnection.open(admin, password: adminPassword)
        defer { Task { await admin.close() } }
        return try await admin.readOnly(timeout: .seconds(10)) { transaction in
            var count = 0
            try await transaction.forEachRow(
                PostgresQuery(unsafeSQL: "SELECT count(*) FROM public.\(table)")
            ) { row in count = Int(try row.decode(Int64.self)) }
            return count
        }
    }
}

private func describe(_ engine: DuckDBEngine, _ id: String) async throws -> [String: String] {
    let result = try await engine.run("DESCRIBE \(tableName(JSString(id)))")
    guard let names = result.column(named: "column_name"),
        let types = result.column(named: "column_type")
    else { return [:] }
    var map: [String: String] = [:]
    for row in 0..<result.rowCount { map[names.text(at: row) ?? ""] = types.text(at: row) }
    return map
}

private func count(_ engine: DuckDBEngine, _ id: String) async throws -> Int {
    let result = try await engine.run("SELECT count(*) AS n FROM \(tableName(JSString(id)))")
    return Int(result.column(named: "n")?.text(at: 0) ?? "") ?? -1
}

func catches(_ body: () async throws -> Void) async -> (any Error)? {
    do {
        try await body()
        return nil
    } catch {
        return error
    }
}

@Suite(.enabled(if: TestDatabase.isAvailable, "Set DM_TEST_PG_HOST to run the Postgres tests"))
struct PostgresSuite {
    // MARK: The browser

    @Test func `the browser lists what the role may read, and none of Postgres' own schemas`()
        async throws
    {
        let database = try await TestDatabase.connect()
        let schemas = try await database.schemas()
        #expect(schemas.contains("public"))
        for system in ["pg_catalog", "information_schema", "pg_toast"] {
            #expect(!schemas.contains(system))
        }
        #expect(!schemas.contains { $0.hasPrefix("pg_temp_") || $0.hasPrefix("pg_toast") })

        let tables = try await database.allTables()
        let names = Set(tables.filter { $0.schema == "public" }.map(\.name))
        #expect(names.isSuperset(of: ["orders", "slow_orders", "many_orders"]))
        #expect(!names.contains("secret_notes"))
        #expect(!tables.contains { $0.schema == "pg_catalog" || $0.schema == "information_schema" })
        #expect(tables.first { $0.name == "many_orders" }?.isView == true)
        #expect(tables.first { $0.name == "orders" }?.isView == false)
        #expect(try await database.tables(in: "public").map(\.name) == names.sorted())
        await database.close()
    }

    /// Each name is `schema.table`, split at the first dot
    @Test(arguments: [
        "public.secret_notes", "pg_catalog.pg_authid", "pg_catalog.pg_roles",
        "information_schema.tables", "public.orders; SELECT 1", #"public.orders" --"#,
        "public.ORDERS", "nope.orders",
    ])
    func `a table not found in the catalog is never read`(name: String) async throws {
        let dot = try #require(name.firstIndex(of: "."))
        let schema = String(name[..<dot])
        let table = String(name[name.index(after: dot)...])
        let database = try await TestDatabase.connect()
        let error = await catches {
            _ = try await database.resolveTable(schema: schema, table: table)
        }
        let found = try #require(error as? DatabaseError)
        #expect(found.code == .notFound)
        #expect(!found.message.contains(table))
        await database.close()
    }

    @Test func `a table is resolved to its columns and their base types`() async throws {
        let database = try await TestDatabase.connect()
        let orders = try await database.resolveTable(schema: "public", table: "orders")
        #expect(orders.columns.count == 15)
        let types = Dictionary(uniqueKeysWithValues: orders.columns.map { ($0.name, $0.typeOid) })
        #expect(types["order_id"] == 25)
        #expect(types["order_date"] == 1082)
        #expect(types["sales"] == 1700)
        #expect(types["quantity"] == 23)
        await database.close()
    }

    // MARK: Read-only, one statement, a timeout

    @Test func `a write is refused by the read-only transaction`() async throws {
        let before = try await TestDatabase.adminCount("secret_notes")
        let database = try await TestDatabase.connect()
        let error = await catches {
            try await database.readOnly(timeout: .seconds(10)) { transaction in
                try await transaction.run("SELECT public.dm_write()")
            }
        }
        #expect((error as? DatabaseError)?.code == .refused)
        #expect(try await TestDatabase.adminCount("secret_notes") == before)
        // The connection survived the error, rolled back, and still works
        #expect(try await database.schemas().contains("public"))
        await database.close()
    }

    @Test func `a query error blanks out the user and the database it names`() async throws {
        let database = try await TestDatabase.connect()
        let error = await catches {
            try await database.readOnly(timeout: .seconds(10)) { transaction in
                // Postgres' message quotes the value it couldn't read: the login's own names
                try await transaction.run(
                    "SELECT (current_user || '/' || pg_catalog.current_database())::pg_catalog.int4"
                )
            }
        }
        let failure = try #require(error as? DatabaseError)
        #expect(failure.code == .queryFailed)
        #expect(failure.message.contains("[redacted]/[redacted]"))
        #expect(!failure.message.contains("dm_reader"))
        #expect(!failure.message.contains("\"\(TestDatabase.database)\""))
        await database.close()
    }

    @Test func `only one statement runs, a second one is refused before anything runs`()
        async throws
    {
        let database = try await TestDatabase.connect()
        let error = await catches {
            try await database.readOnly(timeout: .seconds(10)) { transaction in
                try await transaction.run("SELECT 1; SELECT public.dm_write()")
            }
        }
        #expect((error as? DatabaseError)?.code == .queryFailed)
        await database.close()
    }

    @Test func `the statement timeout stops a slow query in Postgres`() async throws {
        let database = try await TestDatabase.connect(
            limits: PostgresLimits(extractTimeout: .seconds(1)))
        let engine = try DuckDBEngine()
        let started = ContinuousClock.now
        let error = await catches {
            _ = try await engine.loadDatabaseTable(
                DatabaseTableRequest(schema: "public", table: "slow_orders"), from: database)
        }
        let failure = try #require(error as? DatabaseError)
        #expect(failure.code == .timeout)
        #expect(failure.message == "The query took too long and was stopped")
        #expect(ContinuousClock.now - started < .seconds(8))
        // Nothing half-loaded is left behind
        let tables = try await engine.run("SELECT table_name FROM duckdb_tables()")
        #expect(tables.rowCount == 0)
        await engine.close()
        await database.close()
    }

    // MARK: Extract

    @Test func `an extract follows the file path, with column types from the database`()
        async throws
    {
        let database = try await TestDatabase.connect()
        let engine = try DuckDBEngine()
        let source = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "orders"), from: database)
        #expect(source.id == "orders")
        #expect(source.name == "Orders")
        #expect(
            source.connection
                == .server(
                    ServerConnection(
                        server: JSString(TestDatabase.reader().server),
                        database: JSString(TestDatabase.database), table: "public.orders",
                        mode: .extract)))
        #expect(try await count(engine, "orders") == TestDatabase.orderRows)
        let types = try await describe(engine, "orders")
        #expect(types["order_id"] == "VARCHAR")
        #expect(types["order_date"] == "DATE")
        #expect(types["sales"] == "DOUBLE")
        #expect(types["quantity"] == "INTEGER")
        // The view a sheet reads, by field id, like a file's
        let view = try await engine.run("SELECT count(*) AS n FROM \(viewName("orders"))")
        #expect(view.column(named: "n")?.text(at: 0) == String(TestDatabase.orderRows))
        let fields = Set(source.fields.map(\.id.string))
        #expect(fields.isSuperset(of: ["order_id", "order_date", "sales", "quantity"]))
        await engine.close()
        await database.close()
    }

    @Test func `an extract stops at the row cap, in batches that grow after the first row`()
        async throws
    {
        let database = try await TestDatabase.connect(
            limits: PostgresLimits(extractMaxRows: 25_000))
        let engine = try DuckDBEngine()
        let seen = Seen()
        _ = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "many_orders"), from: database,
            onBatch: { rows in seen.add(rows) })
        #expect(try await count(engine, "many_orders") == 25_000)
        let batches = seen.values
        // One row first, then chunks, and each batch only after the one before was appended
        #expect(batches.count > 2)
        #expect(batches.first == 1)
        #expect(batches == batches.sorted())
        #expect(batches.last == 25_000)

        // A sample asks for fewer
        _ = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "many_orders", rowLimit: 1234),
            from: database)
        #expect(try await count(engine, "many_orders") == 1234)
        await engine.close()
        await database.close()
    }

    @Test func `the next FETCH waits for the batch before it to be written`() async throws {
        let database = try await TestDatabase.connect()
        let table = try await database.resolveTable(schema: "public", table: "many_orders")
        let writes = Writes()
        let total = try await database.streamExtract(table, maxRows: 30_000, chunkRows: 5_000) {
            batch in
            // A slow writer: if the reader ran ahead, a second batch would arrive meanwhile
            writes.begin(rows: batch.rowCount)
            try await Task.sleep(for: .milliseconds(50))
            writes.end()
        }
        #expect(total == 30_000)
        #expect(writes.mostAtOnce == 1)
        #expect(writes.rows == 30_000)
        #expect(writes.batches > 2)
        await database.close()
    }

    @Test func `a FETCH past the size cap fails, and the connection carries on`() async throws {
        let database = try await TestDatabase.connect()
        let table = try await database.resolveTable(schema: "public", table: "orders")
        let error = await catches {
            _ = try await database.streamExtract(
                table, maxRows: 1_000, chunkRows: 500, maxBatchBytes: 2_000
            ) { _ in }
        }
        #expect((error as? DatabaseError)?.message == "The table's rows are too large to read")
        #expect(try await database.schemas().contains("public"))
        await database.close()
    }

    @Test func `a cancelled extract stops at once and leaves the last extract in place`()
        async throws
    {
        let database = try await TestDatabase.connect()
        let engine = try DuckDBEngine()
        let first = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "orders"), from: database)

        // Refresh the same source from the slow view, then give up on it
        let refresh = Task {
            try await engine.loadDatabaseTable(
                DatabaseTableRequest(schema: "public", table: "slow_orders"), from: database,
                existing: first)
        }
        try await Task.sleep(for: .milliseconds(600))
        let cancelled = ContinuousClock.now
        refresh.cancel()
        let result = await refresh.result
        #expect(ContinuousClock.now - cancelled < .seconds(3))
        #expect(throws: CancellationError.self) { try result.get() }
        #expect(try await count(engine, "orders") == TestDatabase.orderRows)
        let staging = try await engine.run(
            "SELECT table_name FROM duckdb_tables() WHERE table_name LIKE 'dm_extract_%'")
        #expect(staging.rowCount == 0)

        // The connection is still good for the next extract
        let again = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "orders"), from: database,
            existing: first)
        #expect(again.id == first.id)
        await engine.close()
        await database.close()
    }

    @Test func `a refresh keeps the source's id, name and the user's field edits`() async throws {
        let database = try await TestDatabase.connect()
        let engine = try DuckDBEngine()
        var source = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "orders"), from: database)
        source.name = "Orders on the server"
        source = try renameField(source, "sales", "Revenue")
        let again = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "orders"), from: database,
            existing: source)
        #expect(again.id == source.id)
        #expect(again.name == "Orders on the server")
        #expect(again.fields == source.fields)
        #expect(again.fields.contains { $0.base.id == "sales" && $0.base.name == "Revenue" })

        // A source the web saved keeps its connection exactly as written, so the workbook
        // saves the same: a server with no port, a table with no schema, live mode
        var web = source
        web.connection = .server(
            ServerConnection(server: "warehouse", database: "sales", table: "orders", mode: .live))
        let reread = try await engine.loadDatabaseTable(
            DatabaseTableRequest(schema: "public", table: "orders"), from: database, existing: web)
        #expect(reread.connection == web.connection)
        await engine.close()
        await database.close()
    }

    // MARK: Connecting

    @Test func `a wrong password says so without repeating anything typed`() async throws {
        let typed = "typed-wrong-password-\(UUID().uuidString)"
        let error = await catches {
            _ = try await DatabaseConnection.open(TestDatabase.reader(), password: Password(typed))
        }
        let failure = try #require(error as? DatabaseError)
        #expect(failure.code == .connectFailed)
        #expect(failure.message == "Postgres rejected the user name or password")
        #expect(!failure.message.contains("dm_reader"))
        #expect(!failure.message.contains(TestDatabase.host))
    }

    @Test func `a database that isn't there is named by nobody`() async throws {
        var login = TestDatabase.reader()
        login.database = "typed_missing_database_xyz"
        let error = await catches {
            _ = try await DatabaseConnection.open(login, password: TestDatabase.readerPassword)
        }
        let failure = try #require(error as? DatabaseError)
        #expect(failure.message == "That database does not exist")
    }

    // Here rather than with the failures below: it asks the DNS resolver, which may go out to
    // the network
    @Test func `a host name that doesn't resolve is not repeated back`() async throws {
        let login = DatabaseLogin(
            host: "typed-host.invalid", database: "d", user: "u", sslMode: .verifyFull)
        let error = await catches {
            _ = try await DatabaseConnection.open(login, password: Password("pw"))
        }
        let failure = try #require(error as? DatabaseError)
        #expect(failure.code == .connectFailed)
        #expect(!failure.message.contains("typed-host"))
    }

    @Test func `SSL modes that insist on SSL fail cleanly on a server without it`() async throws {
        // The local and CI servers run without SSL: prefer falls back, require and verify-full refuse
        let preferred = try await DatabaseConnection.open(
            TestDatabase.reader(ssl: .prefer), password: TestDatabase.readerPassword)
        await preferred.close()
        for mode in [SSLMode.require, .verifyFull] {
            let error = await catches {
                _ = try await DatabaseConnection.open(
                    TestDatabase.reader(ssl: mode), password: TestDatabase.readerPassword)
            }
            let failure = try #require(error as? DatabaseError)
            #expect(failure.code == .connectFailed)
            #expect(failure.message.contains("SSL"))
        }
    }
}

@Suite struct ConnectFailureTests {
    @Test func `an address nobody answers at is not repeated back`() async throws {
        let login = DatabaseLogin(
            host: "127.0.0.1", port: 1, database: "typed_db", user: "typed_user", sslMode: .disable)
        let error = await catches {
            _ = try await DatabaseConnection.open(login, password: Password("typed-secret"))
        }
        let failure = try #require(error as? DatabaseError)
        #expect(failure.code == .connectFailed)
        #expect(failure.message == "Could not reach a database at that address")
        for typed in ["127.0.0.1", ":1", "typed_db", "typed_user", "typed-secret"] {
            #expect(!failure.message.contains(typed))
        }
    }

    @Test func `a closed connection says so`() async throws {
        let login = DatabaseLogin(
            host: "127.0.0.1", port: 1, database: "d", user: "u", sslMode: .disable)
        let database = try DatabaseConnection(login, password: Password(""), limits: .standard)
        await database.close()
        let error = await catches { _ = try await database.schemas() }
        #expect((error as? DatabaseError)?.message == "This connection is closed. Connect again.")
    }
}

/// The writes a slow sink saw: how many overlapped, and the rows they held
private final class Writes: Sendable {
    private struct State {
        var running = 0
        var mostAtOnce = 0
        var rows = 0
        var batches = 0
    }

    private let state = Mutex(State())

    func begin(rows: Int) {
        state.withLock {
            $0.running += 1
            $0.mostAtOnce = max($0.mostAtOnce, $0.running)
            $0.rows += rows
            $0.batches += 1
        }
    }

    func end() { state.withLock { $0.running -= 1 } }
    var mostAtOnce: Int { state.withLock { $0.mostAtOnce } }
    var rows: Int { state.withLock { $0.rows } }
    var batches: Int { state.withLock { $0.batches } }
}

/// Batch counts seen by `onBatch`, from the extract's task
final class Seen: Sendable {
    private let list = Mutex<[Int]>([])
    func add(_ value: Int) { list.withLock { $0.append(value) } }
    var values: [Int] { list.withLock { $0 } }
}
