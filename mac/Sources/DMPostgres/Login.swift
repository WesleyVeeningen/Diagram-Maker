import Foundation

// What the connect sheet asks for, and the limits every query runs under (port of
// server/src/connections.ts and config.ts). The password is kept apart from the rest: a
// `DatabaseLogin` is safe to keep, show and compare, a `Password` only travels to the Keychain
// and to Postgres.

/// How the connection is encrypted. The modes mean what they mean in libpq.
public enum SSLMode: String, CaseIterable, Hashable, Sendable {
    /// Checks the certificate against the trusted roots, and the host name against it
    case verifyFull = "verify-full"
    /// Encrypts, but doesn't check who answers
    case require
    /// Encrypts when the server offers it, else sends in the clear
    case prefer
    /// Never encrypts
    case disable

    /// The connect sheet's wording (the web's `SSL_LABELS`)
    public var label: String {
        switch self {
        case .verifyFull: "Verify certificate (verify-full)"
        case .require: "Encrypt, don’t verify (require)"
        case .prefer: "Encrypt if possible (prefer)"
        case .disable: "No encryption (disable)"
        }
    }

    /// Until the person picks one: verify certificates, except on this machine
    public static func standard(forHost host: String) -> SSLMode {
        isLocalHost(host) ? .prefer : .verifyFull
    }

    /// Whether this mode guards a password at least as well as `other`: it never sends one
    /// where `other` wouldn't
    public func isAtLeast(_ other: SSLMode) -> Bool { strength >= other.strength }

    private var strength: Int {
        switch self {
        case .disable: 0
        case .prefer: 1
        case .require: 2
        case .verifyFull: 3
        }
    }
}

/// This machine, by the names the web app accepts for it
public func isLocalHost(_ host: String) -> Bool {
    ["localhost", "127.0.0.1", "::1", "[::1]"].contains(
        host.trimmingCharacters(in: .whitespaces).lowercased())
}

/// Who connects where: everything about a login except its password. The Keychain keeps one
/// password per host, port, database and user, with the SSL mode beside it.
public struct DatabaseLogin: Hashable, Sendable {
    public var host: String
    public var port: Int
    public var database: String
    public var user: String
    public var sslMode: SSLMode

    public init(host: String, port: Int = 5432, database: String, user: String, sslMode: SSLMode) {
        self.host = host
        self.port = port
        self.database = database
        self.user = user
        self.sslMode = sslMode
    }

    /// `host:port`, what the workbook stores as `server` (as the web does)
    public var server: String { "\(host):\(port)" }

    /// The same login, ignoring the SSL mode: what makes it one Keychain item
    func sameItem(as other: DatabaseLogin) -> Bool {
        host == other.host && port == other.port && database == other.database
            && user == other.user
    }
}

/// `host:port` from a workbook -> host and port. The port follows the last colon, so `::1:5432`
/// is host `::1`. A server with no colon at all is a host on Postgres' port (the schema allows
/// any name there). Nil when there is a colon but no port after it.
public func splitServer(_ server: String) -> (host: String, port: Int)? {
    guard let colon = server.lastIndex(of: ":") else {
        return server.isEmpty ? nil : (server, 5432)
    }
    let host = String(server[..<colon])
    guard !host.isEmpty, let port = Int(server[server.index(after: colon)...]),
        (1...65535).contains(port)
    else { return nil }
    return (host, port)
}

/// A password. It prints as a mask everywhere (`print`, string interpolation, `dump`, a log),
/// and it isn't `Codable`, so it can't end up in a workbook or a preference by accident. Only
/// `revealed` gives the text, for the Keychain and for Postgres.
public struct Password: Hashable, Sendable, CustomStringConvertible, CustomDebugStringConvertible,
    CustomReflectable
{
    public let revealed: String

    public init(_ text: String) {
        revealed = text
    }

    public var isEmpty: Bool { revealed.isEmpty }
    public var description: String { "••••••" }
    public var debugDescription: String { "Password(••••••)" }
    public var customMirror: Mirror { Mirror(self, children: [], displayStyle: .struct) }
}

/// The limits every query runs under (the web's `DM_*` defaults in server/src/config.ts)
public struct PostgresLimits: Hashable, Sendable {
    /// `statement_timeout` for a catalog lookup
    public var statementTimeout: Duration
    /// `statement_timeout` for each FETCH of an extract
    public var extractTimeout: Duration
    /// An extract stops at this many rows
    public var extractMaxRows: Int
    /// Opening a connection, up to the first answer
    public var connectTimeout: Duration

    public init(
        statementTimeout: Duration = .seconds(15), extractTimeout: Duration = .seconds(120),
        extractMaxRows: Int = 5_000_000, connectTimeout: Duration = .seconds(10)
    ) {
        self.statementTimeout = statementTimeout
        self.extractTimeout = extractTimeout
        self.extractMaxRows = extractMaxRows
        self.connectTimeout = connectTimeout
    }

    public static let standard = PostgresLimits()
}

extension Duration {
    /// Whole milliseconds, at least 1, for `statement_timeout`
    var wholeMilliseconds: Int {
        let (seconds, attoseconds) = components
        return max(1, Int(seconds) * 1000 + Int(attoseconds / 1_000_000_000_000_000))
    }
}
