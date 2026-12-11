import Foundation
import Testing

@testable import DMPostgres

// The safety rules that need no database: quoting, redaction, the SSL default, and a password
// that never prints.

@Suite struct SafetyTests {
    @Test(arguments: ["localhost", "127.0.0.1", "::1", "[::1]", " LocalHost "])
    func `this machine prefers SSL and doesn't insist`(host: String) {
        #expect(SSLMode.standard(forHost: host) == .prefer)
    }

    @Test(arguments: ["db.example.com", "10.0.0.5", "localhost.example.com", "127.0.0.2"])
    func `any other host verifies the certificate`(host: String) {
        #expect(SSLMode.standard(forHost: host) == .verifyFull)
    }

    @Test func `the SSL modes are libpq's names`() {
        #expect(
            SSLMode.allCases.map(\.rawValue) == ["verify-full", "require", "prefer", "disable"])
    }

    @Test func `a password prints as a mask everywhere`() {
        let password = Password("hunter2-very-secret")
        #expect("\(password)" == "••••••")
        #expect(String(describing: password) == "••••••")
        #expect(String(reflecting: password) == "Password(••••••)")
        var dumped = ""
        dump(password, to: &dumped)
        #expect(!dumped.contains("hunter2"))
        let login = DatabaseLogin(
            host: "db", database: "sales", user: "reader", sslMode: .verifyFull)
        var loginDump = ""
        dump(login, to: &loginDump)
        #expect(!loginDump.contains("hunter2"))
    }

    @Test func `a connection, which holds the password, prints as a mask too`() async throws {
        let login = DatabaseLogin(
            host: "db", database: "sales", user: "reader", sslMode: .verifyFull)
        let database = try DatabaseConnection(
            login, password: Password("hunter2-very-secret"), limits: .standard)
        var dumped = ""
        dump(database, to: &dumped)
        #expect(!dumped.contains("hunter2"))
        #expect("\(database)" == "DatabaseConnection(••••••)")
        #expect(!String(reflecting: database).contains("hunter2"))
        await database.close()
    }

    @Test func `the SSL modes rank by how well they guard a password`() {
        #expect(SSLMode.verifyFull.isAtLeast(.require))
        #expect(SSLMode.require.isAtLeast(.prefer))
        #expect(SSLMode.prefer.isAtLeast(.disable))
        #expect(SSLMode.prefer.isAtLeast(.prefer))
        #expect(!SSLMode.require.isAtLeast(.verifyFull))
        #expect(!SSLMode.disable.isAtLeast(.prefer))
    }

    @Test func `redact removes secrets and connection strings`() {
        let message =
            "failed for postgres://bob:hunter2@db:5432/sales and password=hunter2 and POSTGRESQL://x"
        let clean = redact(message, secrets: ["hunter2"])
        #expect(!clean.contains("hunter2"))
        #expect(!clean.contains("bob:"))
        #expect(clean.contains("postgres://[redacted]"))
        #expect(clean.contains("POSTGRESQL://[redacted]"))
        #expect(redact("Password = abc def") == "password=[redacted] def")
    }

    @Test func `the longest secret goes first, so no part of a name is left`() {
        let clean = redact(
            #"database "app_prod" of user "app""#, secrets: ["app", "app_prod"])
        #expect(clean == #"database "[redacted]" of user "[redacted]""#)
    }

    @Test func `a secret too short to blank out keeps Postgres' message from the app`() {
        let message = #"invalid input syntax for type integer: "ab/sales""#
        #expect(
            serverMessage(message, secrets: ["hunter2", "sales"])
                == #"invalid input syntax for type integer: "ab/[redacted]""#)
        #expect(
            serverMessage(message, secrets: ["hunter2", "ab", "sales"])
                == "Postgres could not run the query")
        #expect(serverMessage(nil, secrets: []) == "Postgres could not run the query")
    }

    @Test func `a value that comes after the deadline is handed back to be closed`() async {
        let late = Seen()
        let started = ContinuousClock.now
        let discard: @Sendable (Int) -> Void = { late.add($0) }
        let error = await catches {
            _ = try await withDeadline(.milliseconds(50), discard: discard) {
                // Ignores the cancel, as a connect that is already under way may
                try? await Task.sleep(for: .milliseconds(300))
                return 7
            }
        }
        #expect((error as? DatabaseError)?.message == "Connecting to the database timed out")
        #expect(late.values == [7])
        #expect(ContinuousClock.now - started < .seconds(5))
    }

    @Test func `names are quoted, never pasted`() throws {
        #expect(try quotePG("orders") == #""orders""#)
        #expect(try quotePG(#"a"; DROP TABLE x; --"#) == #""a""; DROP TABLE x; --""#)
        #expect(throws: DatabaseError.self) { try quotePG("a\0b") }
    }

    @Test func `only names Postgres can have fit`() {
        #expect(fitsIdentifier("orders"))
        #expect(fitsIdentifier(String(repeating: "a", count: 63)))
        #expect(!fitsIdentifier(String(repeating: "a", count: 64)))
        // 63 bytes, not characters
        #expect(!fitsIdentifier(String(repeating: "é", count: 32)))
        #expect(!fitsIdentifier(""))
        #expect(!fitsIdentifier("a\0b"))
    }

    @Test func `the workbook's table reference splits at the first dot`() {
        #expect(parseTableRef("public.orders") == ("public", "orders"))
        #expect(parseTableRef("sales.q1.orders") == ("sales", "q1.orders"))
        #expect(parseTableRef("orders") == ("public", "orders"))
        #expect(parseTableRef(".orders") == ("public", ".orders"))
        #expect(parseTableRef("orders.") == ("public", "orders."))
        #expect(tableRef(schema: "public", table: "orders") == "public.orders")
    }

    @Test func `the workbook's server splits at the last colon`() {
        #expect(splitServer("db.example.com:5432")! == ("db.example.com", 5432))
        #expect(splitServer("::1:6543")! == ("::1", 6543))
        #expect(splitServer("warehouse")! == ("warehouse", 5432))
        #expect(splitServer("") == nil)
        #expect(splitServer(":5432") == nil)
        #expect(splitServer("db:0") == nil)
        #expect(splitServer("db:x") == nil)
        let login = DatabaseLogin(
            host: "db", port: 6543, database: "d", user: "u", sslMode: .prefer)
        #expect(login.server == "db:6543")
    }

    @Test func `the login is checked before anything goes out, naming the field only`() {
        func problem(_ login: DatabaseLogin) -> String? {
            do {
                try DatabaseConnection.validate(login)
                return nil
            } catch {
                return error.message
            }
        }
        let good = DatabaseLogin(host: "db", database: "d", user: "u", sslMode: .prefer)
        #expect(problem(good) == nil)
        var login = good
        login.host = "  "
        #expect(problem(login) == "Enter the database host")
        login = good
        login.port = 70_000
        #expect(problem(login) == "The port must be a number from 1 to 65535")
        login = good
        login.database = ""
        #expect(problem(login) == "Enter the database name")
        login = good
        login.user = "typed\0user"
        #expect(problem(login).map { !$0.contains("typed") } == true)
    }

    @Test func `statement timeouts are whole milliseconds`() {
        #expect(Duration.seconds(15).wholeMilliseconds == 15_000)
        #expect(Duration.milliseconds(1500).wholeMilliseconds == 1500)
        #expect(Duration.microseconds(10).wholeMilliseconds == 1)
    }
}
