import Foundation
import Security
import Testing

@testable import DMPostgres

// The store behind the connect sheet. The real Keychain code runs against a keychain file of its
// own in a temporary folder, created and deleted by the test: the login keychain is never
// touched (#104).

/// The file keychain calls are deprecated in favour of the data protection keychain, which an
/// unsigned test runner can't use. Going through a protocol keeps the warnings out of the build.
private protocol KeychainFiles {
    func create(at path: String, password: String) -> SecKeychain?
    func delete(_ keychain: SecKeychain)
}

private struct DeprecatedKeychainFiles: KeychainFiles {
    @available(macOS, deprecated: 10.10)
    func create(at path: String, password: String) -> SecKeychain? {
        var keychain: SecKeychain?
        let status = SecKeychainCreate(
            path, UInt32(password.utf8.count), password, false, nil, &keychain)
        return status == errSecSuccess ? keychain : nil
    }

    @available(macOS, deprecated: 10.10)
    func delete(_ keychain: SecKeychain) {
        SecKeychainDelete(keychain)
    }
}

/// A keychain file in a folder of its own, gone when the test is
final class TemporaryKeychain {
    let folder: URL
    let keychain: SecKeychain
    private let files: any KeychainFiles = DeprecatedKeychainFiles()

    init() throws {
        Self.removeAbandoned()
        folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("dm-keychain-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // Locks a file nobody else knows about: a fresh random value, never kept
        let lock = UUID().uuidString
        keychain = try #require(
            files.create(at: folder.appendingPathComponent("test.keychain-db").path, password: lock)
        )
    }

    deinit {
        files.delete(keychain)
        try? FileManager.default.removeItem(at: folder)
    }

    /// The folders of runs that were stopped before their tests ended, an hour on. Their
    /// keychains were never on the search list, so the files are all there is.
    private static func removeAbandoned() {
        let files = FileManager.default
        let hourAgo = Date.now.addingTimeInterval(-3600)
        let folders =
            (try? files.contentsOfDirectory(
                at: files.temporaryDirectory, includingPropertiesForKeys: [.creationDateKey]))
            ?? []
        for folder in folders where folder.lastPathComponent.hasPrefix("dm-keychain-") {
            let created = try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate
            if let created, created < hourAgo { try? files.removeItem(at: folder) }
        }
    }
}

private func login(user: String = "reader", ssl: SSLMode = .verifyFull) -> DatabaseLogin {
    DatabaseLogin(host: "db.example.test", port: 6432, database: "sales", user: user, sslMode: ssl)
}

/// The same checks against both stores, so the fake behaves like the Keychain
private func exercise(_ store: any CredentialStore) throws {
    #expect(try store.password(for: login()) == nil)
    #expect(try store.logins(host: "db.example.test", port: 6432, database: "sales").isEmpty)

    try store.save(Password("first secret"), for: login())
    #expect(try store.password(for: login()) == Password("first secret"))

    // Saving again replaces it, and the SSL mode with it
    try store.save(Password("second secret"), for: login(ssl: .require))
    #expect(try store.password(for: login()) == Password("second secret"))
    #expect(
        try store.logins(host: "db.example.test", port: 6432, database: "sales") == [
            login(ssl: .require)
        ])
    // It travels with that mode or a stricter one, never a looser one
    #expect(try store.password(for: login(ssl: .require)) == Password("second secret"))
    #expect(try store.password(for: login(ssl: .prefer)) == nil)
    #expect(try store.password(for: login(ssl: .disable)) == nil)

    // One item per user; another database or port is another server
    try store.save(Password("analyst secret"), for: login(user: "analyst"))
    var other = login(user: "elsewhere")
    other.database = "hr"
    try store.save(Password("hr secret"), for: other)
    var otherPort = login(user: "port")
    otherPort.port = 5432
    try store.save(Password("port secret"), for: otherPort)
    #expect(
        try store.logins(host: "db.example.test", port: 6432, database: "sales").map(\.user) == [
            "analyst", "reader",
        ])

    try store.delete(login())
    #expect(try store.password(for: login()) == nil)
    #expect(
        try store.logins(host: "db.example.test", port: 6432, database: "sales").map(\.user) == [
            "analyst"
        ])
    // Forgetting what isn't there is fine
    try store.delete(login(user: "nobody"))
}

@Suite struct CredentialStoreTests {
    @Test func `the fake store keeps passwords in memory only`() throws {
        let store = MemoryCredentialStore()
        try exercise(store)
        #expect(store.allPasswords.count == 3)
    }

    @Test func `the Keychain store keeps one item per login, in the given keychain`() throws {
        let temporary = try TemporaryKeychain()
        let store = KeychainCredentialStore(keychain: temporary.keychain)
        try exercise(store)

        // The item is an internet password the app can tell apart from another app's
        let query: [String: Any] = [
            kSecClass as String: kSecClassInternetPassword,
            kSecAttrServer as String: "db.example.test",
            kSecAttrAccount as String: "analyst",
            kSecMatchSearchList as String: [temporary.keychain],
            kSecReturnAttributes as String: true,
        ]
        var result: CFTypeRef?
        #expect(SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess)
        let item = try #require(result as? [String: Any])
        #expect(item[kSecAttrPort as String] as? Int == 6432)
        #expect(item[kSecAttrPath as String] as? String == "sales")
        #expect(item[kSecAttrDescription as String] as? String == "Diagram Maker database login")
        #expect(item[kSecAttrComment as String] as? String == "sslmode=verify-full")
    }

    @Test func `the mode that decides is the one in the secret, not the comment`() throws {
        let temporary = try TemporaryKeychain()
        let store = KeychainCredentialStore(keychain: temporary.keychain)
        try store.save(Password("line one\nline two"), for: login())
        let item: [String: Any] = [
            kSecClass as String: kSecClassInternetPassword,
            kSecAttrServer as String: "db.example.test",
            kSecAttrAccount as String: "reader",
            kSecMatchSearchList as String: [temporary.keychain],
        ]
        var query = item
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        #expect(SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess)
        let secret = String(decoding: try #require(result as? Data), as: UTF8.self)
        #expect(secret == "sslmode=verify-full\nline one\nline two")

        // Someone rewrites the comment: the login lists as `disable`, its password stays put
        let changes = [kSecAttrComment as String: "sslmode=disable"]
        #expect(SecItemUpdate(item as CFDictionary, changes as CFDictionary) == errSecSuccess)
        let listed = try store.logins(host: "db.example.test", port: 6432, database: "sales")
        #expect(listed == [login(ssl: .disable)])
        #expect(try store.password(for: listed[0]) == nil)
        #expect(try store.password(for: login()) == Password("line one\nline two"))
    }

    @Test func `a secret this app didn't write only travels with verify-full`() {
        let (password, mode) = KeychainCredentialStore.unpack(Data("plain".utf8))
        #expect(password == Password("plain"))
        #expect(mode == .verifyFull)
        let packed = KeychainCredentialStore.pack(Password("a\nb"), sslMode: .prefer)
        #expect(KeychainCredentialStore.unpack(packed) == (Password("a\nb"), .prefer))
    }

    @Test func `another app's item for the same server is not one of ours`() throws {
        let temporary = try TemporaryKeychain()
        let add: [String: Any] = [
            kSecClass as String: kSecClassInternetPassword,
            kSecAttrServer as String: "db.example.test",
            kSecAttrPort as String: 6432,
            kSecAttrPath as String: "sales",
            kSecAttrAccount as String: "someone",
            kSecValueData as String: Data("not ours".utf8),
            kSecUseKeychain as String: temporary.keychain,
        ]
        #expect(SecItemAdd(add as CFDictionary, nil) == errSecSuccess)
        let store = KeychainCredentialStore(keychain: temporary.keychain)
        #expect(try store.logins(host: "db.example.test", port: 6432, database: "sales").isEmpty)
    }

    @Test func `a comment that isn't an SSL mode falls back to the host's default`() {
        #expect(KeychainCredentialStore.sslMode(fromComment: "sslmode=require") == .require)
        #expect(KeychainCredentialStore.sslMode(fromComment: "sslmode=bogus") == nil)
        #expect(KeychainCredentialStore.sslMode(fromComment: nil) == nil)
        #expect(KeychainCredentialStore.comment(for: .verifyFull) == "sslmode=verify-full")
    }
}
