import Foundation

// Quoting for Postgres (port of server/src/sql.ts). A schema, table or column name is only ever
// used in SQL after it was found in pg_catalog with bound parameters, and then always quoted,
// never pasted in raw. Values never go into SQL text at all: they are bound.

/// Postgres cuts identifiers at 63 bytes, so two longer names could end up the same
public let maxIdentifierBytes = 63

/// `"my ""table"""`. A NUL can't be in a Postgres name; it is refused rather than passed on.
func quotePG(_ name: String) throws(DatabaseError) -> String {
    guard !name.contains("\0") else { throw DatabaseError(.badRequest, "A name can't contain NUL") }
    return "\"" + name.replacingOccurrences(of: "\"", with: "\"\"") + "\""
}

/// Whether Postgres can have a name like this at all
public func fitsIdentifier(_ name: String) -> Bool {
    let bytes = name.utf8.count
    return bytes > 0 && bytes <= maxIdentifierBytes && !name.contains("\0")
}

/// The workbook keeps one string for the table: "schema.table" (`tableRef` in
/// src/data/serverSource.ts)
public func tableRef(schema: String, table: String) -> String {
    "\(schema).\(table)"
}

/// "schema.table" -> its parts, split at the first dot. No dot (or one at either end): the table
/// is in `public`, as on the web.
public func parseTableRef(_ ref: String) -> (schema: String, table: String) {
    guard let dot = ref.firstIndex(of: "."), dot != ref.startIndex,
        ref.index(after: dot) != ref.endIndex
    else { return ("public", ref) }
    return (String(ref[..<dot]), String(ref[ref.index(after: dot)...]))
}
