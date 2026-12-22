import Foundation
import PostgresNIO

// Schemas, tables and columns, read from pg_catalog with bound parameters (port of
// server/src/catalog.ts). A schema or table name the app was given (by the browser, or by a
// workbook) is only used in SQL after it was found here, and then quoted. Every name and type is
// cast to `pg_catalog.text` or `int8` in the SQL, so it arrives in a form the driver reads.

/// A table or view the login may read
public struct CatalogTable: Hashable, Sendable, Identifiable {
    public var schema: String
    public var name: String
    public var isView: Bool

    public init(schema: String, name: String, isView: Bool) {
        self.schema = schema
        self.name = name
        self.isView = isView
    }

    public var id: String { tableRef(schema: schema, table: name) }
}

/// A column, as the catalog describes it
public struct CatalogColumn: Hashable, Sendable {
    public var name: String
    /// The base type's OID (a domain counts as its base type)
    public var typeOid: UInt32

    public init(name: String, typeOid: UInt32) {
        self.name = name
        self.typeOid = typeOid
    }
}

/// A table the app named, found in the catalog: its real schema, name and columns
public struct ResolvedTable: Hashable, Sendable {
    public var schema: String
    public var name: String
    public var columns: [CatalogColumn]
}

/// Postgres' own schemas: never listed, never read. Their tables hold roles, settings and other
/// sessions' queries, not data to chart. `NOT LIKE` is spelled as pg_catalog's own operator on
/// text: pg_catalog has no `name !~~ name`, so a bare `NOT LIKE` on a name would take one from a
/// schema on the search path, if someone had made it.
private let userSchema = """
    n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname::pg_catalog.text OPERATOR(pg_catalog.!~~) 'pg\\_toast%'::pg_catalog.text
      AND n.nspname::pg_catalog.text OPERATOR(pg_catalog.!~~) 'pg\\_temp\\_%'::pg_catalog.text
    """

/// Tables, partitioned tables, views, materialized views and foreign tables
private let readableKinds = "('r', 'p', 'v', 'm', 'f')"

extension DatabaseConnection {
    /// The schemas this login may use, without Postgres' own
    public nonisolated func schemas() async throws -> [String] {
        try await readOnly(timeout: limits.statementTimeout) { transaction in
            var names: [String] = []
            try await transaction.forEachRow(
                PostgresQuery(
                    unsafeSQL: """
                        SELECT n.nspname::pg_catalog.text
                        FROM pg_catalog.pg_namespace n
                        WHERE \(userSchema)
                          AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
                        ORDER BY 1
                        """)
            ) { row in names.append(try row.decode(String.self)) }
            return names
        }
    }

    /// The tables and views of one schema this login may SELECT from
    public nonisolated func tables(in schema: String) async throws -> [CatalogTable] {
        try await listTables(schema: schema)
    }

    /// Every table and view this login may SELECT from, in the schemas it may use: what the
    /// browser shows, in one round trip
    public nonisolated func allTables() async throws -> [CatalogTable] {
        try await listTables(schema: nil)
    }

    private nonisolated func listTables(schema: String?) async throws -> [CatalogTable] {
        try await readOnly(timeout: limits.statementTimeout) { transaction in
            var tables: [CatalogTable] = []
            // `$1 IS NULL` lists every schema; the schema name is a bound parameter either way.
            // A bound value is compared as a `name` with pg_catalog's own `=`: the driver sends
            // text, and an operator for that pair could come from a schema on the search path.
            let query: PostgresQuery = """
                SELECT n.nspname::pg_catalog.text, c.relname::pg_catalog.text,
                       c.relkind IN ('v', 'm')
                FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE (\(schema)::pg_catalog.text IS NULL
                       OR n.nspname OPERATOR(pg_catalog.=) \(schema)::pg_catalog.name)
                  AND \(unescaped: userSchema)
                  AND c.relkind IN \(unescaped: readableKinds)
                  AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
                  AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
                ORDER BY 1, 2
                """
            try await transaction.forEachRow(query) { row in
                let (schema, name, isView) = try row.decode((String, String, Bool).self)
                tables.append(CatalogTable(schema: schema, name: name, isView: isView))
            }
            return tables
        }
    }

    /// A table the app named -> its real schema, name and columns. Throws `notFound` for a table
    /// that isn't there, is in one of Postgres' own schemas, or this login may not read; the
    /// message doesn't repeat the name.
    public nonisolated func resolveTable(schema: String, table: String) async throws
        -> ResolvedTable
    {
        guard fitsIdentifier(schema), fitsIdentifier(table) else { throw notFound }
        return try await readOnly(timeout: limits.statementTimeout) { transaction in
            var oid: Int64?
            try await transaction.forEachRow(
                """
                SELECT c.oid::pg_catalog.int8
                FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname OPERATOR(pg_catalog.=) \(schema)::pg_catalog.name
                  AND c.relname OPERATOR(pg_catalog.=) \(table)::pg_catalog.name
                  AND \(unescaped: userSchema)
                  AND c.relkind IN \(unescaped: readableKinds)
                  AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
                  AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
                """
            ) { row in oid = try row.decode(Int64.self) }
            guard let oid else { throw notFound }

            var columns: [CatalogColumn] = []
            try await transaction.forEachRow(
                """
                SELECT a.attname::pg_catalog.text,
                       (CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END)::pg_catalog.int8
                FROM pg_catalog.pg_attribute a
                JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
                WHERE a.attrelid OPERATOR(pg_catalog.=) \(oid)::pg_catalog.oid
                  AND a.attnum > 0 AND NOT a.attisdropped
                ORDER BY a.attnum
                """
            ) { row in
                let (name, type) = try row.decode((String, Int64).self)
                columns.append(CatalogColumn(name: name, typeOid: UInt32(truncatingIfNeeded: type)))
            }
            return ResolvedTable(schema: schema, name: table, columns: columns)
        }
    }

    private nonisolated var notFound: DatabaseError {
        DatabaseError(.notFound, "That table isn't there, or this user may not read it")
    }
}
