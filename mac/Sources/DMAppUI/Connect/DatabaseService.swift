import DMPostgres

// What the connect sheet and the reopen rule ask of Postgres. The app's answers go to the
// database; a test passes a fake, so the sheet's rules are checked with no server and no network.

public protocol DatabaseService: Sendable {
    /// Signs in and checks the database answers. Errors are `DatabaseError`s that repeat nothing
    /// that was typed.
    func open(_ login: DatabaseLogin, password: Password) async throws -> DatabaseConnection
    /// Every table and view the login may read, in schema order, with Postgres' own schemas left
    /// out
    func tables(in database: DatabaseConnection) async throws -> [CatalogTable]
}

/// The real one
public struct PostgresService: DatabaseService {
    public var limits: PostgresLimits

    public init(limits: PostgresLimits = .standard) { self.limits = limits }

    public func open(_ login: DatabaseLogin, password: Password) async throws
        -> DatabaseConnection
    {
        try await DatabaseConnection.open(login, password: password, limits: limits)
    }

    public func tables(in database: DatabaseConnection) async throws -> [CatalogTable] {
        try await database.allTables()
    }
}
