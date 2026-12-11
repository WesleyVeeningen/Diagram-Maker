import Foundation
import Security
import Synchronization

// Where database passwords live: the Keychain, and nowhere else (docs/mac/architecture.md §6.3,
// §8.4). Not the workbook, not a log, not `UserDefaults`, not the pasteboard. One
// internet-password item per host, port, database and user.
//
// A saved password only travels with the SSL mode it was saved with, or a stricter one (the web's
// rule for its pinned password, server/src/connections.ts). So the mode is kept twice: in the
// item's comment, which lists saved logins without asking for the Keychain's permission, and in
// the protected secret beside the password, which is what decides. The comment is only a hint:
// any process of the user may read it, and perhaps rewrite it.

/// Keeps passwords for database logins. `KeychainCredentialStore` in the app,
/// `MemoryCredentialStore` in tests and previews.
public protocol CredentialStore: Sendable {
    /// Saves the password for a login, or replaces the one saved before
    func save(_ password: Password, for login: DatabaseLogin) throws
    /// The password saved for a login, when `login.sslMode` guards it at least as well as the
    /// mode it was saved with. Nil otherwise, and when there is none.
    func password(for login: DatabaseLogin) throws -> Password?
    /// Every login saved for a host, port and database: one per user
    func logins(host: String, port: Int, database: String) throws -> [DatabaseLogin]
    /// Forgets a login. Nothing happens when it isn't saved.
    func delete(_ login: DatabaseLogin) throws
}

/// The Keychain, through the `SecItem` calls. By default the user's own keychain; tests pass a
/// keychain file of their own, so the login keychain is never touched.
public final class KeychainCredentialStore: CredentialStore, @unchecked Sendable {
    // @unchecked: the one stored property never changes, and the Security framework may be
    // called from any thread

    /// Nil: the default keychain
    private let keychain: SecKeychain?

    /// The `Kind` Keychain Access shows, and the attribute that tells the app's items apart from
    /// another app's login to the same server
    static let itemDescription = "Diagram Maker database login"

    public init(keychain: SecKeychain? = nil) {
        self.keychain = keychain
    }

    public func save(_ password: Password, for login: DatabaseLogin) throws {
        let secret = Self.pack(password, sslMode: login.sslMode)
        var add = itemQuery(login)
        add[kSecValueData as String] = secret
        add[kSecAttrComment as String] = Self.comment(for: login.sslMode)
        add[kSecAttrLabel as String] = "\(login.server)/\(login.database)"
        if let keychain { add[kSecUseKeychain as String] = keychain }
        var status = SecItemAdd(add as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let changes: [String: Any] = [
                kSecValueData as String: secret,
                kSecAttrComment as String: Self.comment(for: login.sslMode),
            ]
            status = SecItemUpdate(searchQuery(login) as CFDictionary, changes as CFDictionary)
        }
        guard status == errSecSuccess else { throw Self.failure("save the password", status) }
    }

    public func password(for login: DatabaseLogin) throws -> Password? {
        var query = searchQuery(login)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw Self.failure("read the password", status)
        }
        let (password, savedMode) = Self.unpack(data)
        return login.sslMode.isAtLeast(savedMode) ? password : nil
    }

    public func logins(host: String, port: Int, database: String) throws -> [DatabaseLogin] {
        var query = baseQuery(host: host, port: port, database: database)
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        if let keychain { query[kSecMatchSearchList as String] = [keychain] }
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [[String: Any]] else {
            throw Self.failure("look up saved logins", status)
        }
        return items.compactMap { item in
            guard let user = item[kSecAttrAccount as String] as? String else { return nil }
            let comment = item[kSecAttrComment as String] as? String
            return DatabaseLogin(
                host: host, port: port, database: database, user: user,
                sslMode: Self.sslMode(fromComment: comment) ?? .standard(forHost: host))
        }
        .sorted { $0.user < $1.user }
    }

    public func delete(_ login: DatabaseLogin) throws {
        let status = SecItemDelete(searchQuery(login) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw Self.failure("forget the password", status)
        }
    }

    // MARK: Queries

    private func baseQuery(host: String, port: Int, database: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassInternetPassword,
            kSecAttrServer as String: host,
            kSecAttrPort as String: port,
            kSecAttrPath as String: database,
            kSecAttrDescription as String: Self.itemDescription,
        ]
    }

    /// The one item of a login, for adding it
    private func itemQuery(_ login: DatabaseLogin) -> [String: Any] {
        var query = baseQuery(host: login.host, port: login.port, database: login.database)
        query[kSecAttrAccount as String] = login.user
        return query
    }

    /// The one item of a login, for finding it (in the test keychain only, when there is one)
    private func searchQuery(_ login: DatabaseLogin) -> [String: Any] {
        var query = itemQuery(login)
        if let keychain { query[kSecMatchSearchList as String] = [keychain] }
        return query
    }

    static func comment(for mode: SSLMode) -> String { "sslmode=\(mode.rawValue)" }

    /// The secret: the comment's `sslmode=…` line, then the password
    static func pack(_ password: Password, sslMode: SSLMode) -> Data {
        Data((comment(for: sslMode) + "\n" + password.revealed).utf8)
    }

    /// The password and the mode it was saved with. A secret in another shape isn't one this
    /// app wrote: its password only travels with `verify-full`.
    static func unpack(_ data: Data) -> (Password, SSLMode) {
        let text = String(decoding: data, as: UTF8.self)
        guard let newline = text.firstIndex(of: "\n"),
            let mode = sslMode(fromComment: String(text[..<newline]))
        else { return (Password(text), .verifyFull) }
        return (Password(String(text[text.index(after: newline)...])), mode)
    }

    static func sslMode(fromComment comment: String?) -> SSLMode? {
        guard let comment, comment.hasPrefix("sslmode=") else { return nil }
        return SSLMode(rawValue: String(comment.dropFirst("sslmode=".count)))
    }

    /// The Keychain's own words for a status code describe the Keychain, never the password
    private static func failure(_ action: String, _ status: OSStatus) -> DatabaseError {
        let reason = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
        return DatabaseError(.credentials, "The Keychain couldn't \(action): \(reason)")
    }
}

/// Passwords in memory, for tests and previews. Nothing is written anywhere.
public final class MemoryCredentialStore: CredentialStore {
    private struct Saved {
        var login: DatabaseLogin
        var password: Password
    }

    private let items = Mutex<[Saved]>([])

    public init() {}

    public func save(_ password: Password, for login: DatabaseLogin) throws {
        items.withLock { items in
            items.removeAll { $0.login.sameItem(as: login) }
            items.append(Saved(login: login, password: password))
        }
    }

    public func password(for login: DatabaseLogin) throws -> Password? {
        items.withLock { items in
            items.first {
                $0.login.sameItem(as: login) && login.sslMode.isAtLeast($0.login.sslMode)
            }?.password
        }
    }

    public func logins(host: String, port: Int, database: String) throws -> [DatabaseLogin] {
        items.withLock { items in
            items.map(\.login)
                .filter { $0.host == host && $0.port == port && $0.database == database }
                .sorted { $0.user < $1.user }
        }
    }

    public func delete(_ login: DatabaseLogin) throws {
        items.withLock { items in items.removeAll { $0.login.sameItem(as: login) } }
    }

    /// Every password kept, for tests that check where a password went
    public var allPasswords: [Password] {
        items.withLock { items in items.map(\.password) }
    }
}
