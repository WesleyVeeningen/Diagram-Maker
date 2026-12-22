import Foundation
import PostgresNIO

// Errors a database can give the app (port of server/src/errors.ts). Every message is written
// for the person using the app and says what failed. It never carries a password, a connection
// string, or anything typed into the connect sheet: not the host, the port, the database or the
// user name (#104). Messages from Postgres itself only pass through `redact`.

/// What went wrong talking to Postgres. Cancelling is not an error: it throws Swift's
/// `CancellationError`, as everywhere else in the app.
public struct DatabaseError: Error, Hashable, Sendable, LocalizedError, CustomStringConvertible {
    public enum Code: String, Hashable, Sendable {
        /// The request itself: an empty field, a name that can't be one
        case badRequest
        /// No such table, or one this user may not read
        case notFound
        /// Could not open a connection: the address, the login, SSL
        case connectFailed
        /// The query can never run here: a write
        case refused
        /// `statement_timeout` fired, or the database stopped answering
        case timeout
        /// More rows than the app takes
        case tooLarge
        /// Postgres turned the query down (a type, a privilege)
        case queryFailed
        /// The Keychain refused to keep or give back a password
        case credentials
        case `internal`
    }

    public let code: Code
    public let message: String

    public init(_ code: Code, _ message: String) {
        self.code = code
        self.message = message
    }

    public var errorDescription: String? { message }
    public var description: String { message }
}

/// Removes every secret from a message, and anything that looks like a connection string.
/// Everything from Postgres goes through here before the app shows it.
public func redact(_ message: String, secrets: [String] = []) -> String {
    var text = message
    // Longest first: user `app` must not turn database `app_prod` into `[redacted]_prod`
    for secret in secrets.sorted(by: { $0.count > $1.count }) where !secret.isEmpty {
        text = text.replacingOccurrences(of: secret, with: "[redacted]")
    }
    text = text.replacing(/(?i)\b(postgres(?:ql)?):\/\/[^\s'"]*/) { match in
        "\(match.output.1)://[redacted]"
    }
    return text.replacing(/(?i)password\s*=\s*\S+/) { _ in "password=[redacted]" }
}

// MARK: Turning driver errors into messages

/// Postgres error codes for a failed login
/// (https://www.postgresql.org/docs/current/errcodes-appendix.html). The wording is the app's:
/// Postgres' own message names the user or the database, which the person typed.
private let connectMessages: [String: String] = [
    "28P01": "Postgres rejected the user name or password",
    "28000": "Postgres rejected this user",
    "3D000": "That database does not exist",
    "42501": "This user may not read that",
    "53300": "Postgres has too many connections open",
    "57P03": "The database is starting up or shutting down. Try again in a moment.",
]

private let sslFailed = "The SSL connection failed. Check the SSL mode, or the server certificate."

/// A failed connect -> a safe error. None of the messages repeats the address or the login.
func connectError(_ error: any Error) -> any Error {
    if error is CancellationError || error is DatabaseError { return error }
    guard let psql = error as? PSQLError else {
        return classifyNetwork(error)
            ?? DatabaseError(.connectFailed, "Could not connect to the database")
    }
    switch psql.code {
    case .server:
        let state = psql.serverInfo?[.sqlState] ?? ""
        return DatabaseError(
            .connectFailed, connectMessages[state] ?? "Postgres refused the connection")
    case .sslUnsupported:
        return DatabaseError(
            .connectFailed,
            "The database server doesn't offer SSL. Pick another SSL mode to connect without it.")
    case .failedToAddSSLHandler, .receivedUnencryptedDataAfterSSLRequest:
        return DatabaseError(.connectFailed, sslFailed)
    case .authMechanismRequiresPassword:
        return DatabaseError(.connectFailed, "This user needs a password")
    case .unsupportedAuthMechanism, .saslError:
        return DatabaseError(
            .connectFailed, "Postgres asked for a way of signing in that the app doesn't support")
    case .queryCancelled:
        return CancellationError()
    default:
        if let underlying = psql.underlying, let network = classifyNetwork(underlying) {
            return network
        }
        return DatabaseError(.connectFailed, "Could not connect to the database")
    }
}

/// Network and TLS failures under a connect, by the type NIO reports them with
private func classifyNetwork(_ error: any Error) -> DatabaseError? {
    switch error {
    case is NIOSSLError, is NIOSSLExtraError, is BoringSSLError:
        return DatabaseError(.connectFailed, sslFailed)
    case let channel as ChannelError:
        if case .connectTimeout = channel {
            return DatabaseError(.connectFailed, "Connecting to the database timed out")
        }
        return DatabaseError(.connectFailed, "Could not reach a database at that address")
    case is NIOConnectionError, is SocketAddressError, is IOError:
        return DatabaseError(.connectFailed, "Could not reach a database at that address")
    case let psql as PSQLError:
        return psql.underlying.flatMap(classifyNetwork)
    default:
        return nil
    }
}

/// Postgres' message about a failed query, with every secret blanked out. Not when a secret is
/// one or two characters long: blanking every `a` out of a message would spell the secret out,
/// so the message is the app's own then.
func serverMessage(_ message: String?, secrets: [String]) -> String {
    guard let message, !secrets.contains(where: { !$0.isEmpty && $0.count < 3 }) else {
        return "Postgres could not run the query"
    }
    return redact(message, secrets: secrets)
}

/// A failed query -> a safe error. Postgres' messages are about the query (a type, a column),
/// never about the connection, but they still go through `redact`.
func queryError(_ error: any Error, secrets: [String]) -> any Error {
    if error is CancellationError || error is DatabaseError { return error }
    guard let psql = error as? PSQLError else {
        return DatabaseError(.internal, "Something went wrong reading from the database")
    }
    switch psql.code {
    case .server:
        let state = psql.serverInfo?[.sqlState] ?? ""
        switch state {
        case "57014": return DatabaseError(.timeout, "The query took too long and was stopped")
        case "25006":
            return DatabaseError(.refused, "Only reading is allowed: the query tried to write")
        case "42501": return DatabaseError(.queryFailed, "This user may not read that")
        case "57P01", "57P02", "57P03":
            return DatabaseError(.connectFailed, "The database closed the connection")
        default:
            return DatabaseError(
                .queryFailed, serverMessage(psql.serverInfo?[.message], secrets: secrets))
        }
    case .queryCancelled:
        return CancellationError()
    case .serverClosedConnection, .clientClosedConnection, .uncleanShutdown, .connectionError:
        return DatabaseError(.connectFailed, "Lost the connection to the database")
    default:
        return DatabaseError(.internal, "Something went wrong reading from the database")
    }
}
