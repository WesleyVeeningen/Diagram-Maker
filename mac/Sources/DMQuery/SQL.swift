import DMCore
import DMSpec
import Foundation

// Small helpers for building SQL safely (port of src/data/sql.ts). Spec strings never go into
// SQL unquoted (risk R7).

/// `"my ""column"""`. Always quoted, so any name (spaces, Unicode, keywords) is safe.
public func quoteIdent(_ name: String) -> String {
    "\"" + name.replacingOccurrences(of: "\"", with: "\"\"") + "\""
}

/// `'it''s'`: a text value as a SQL string literal
public func quoteString(_ value: String) -> String {
    "'" + value.replacingOccurrences(of: "'", with: "''") + "'"
}

/// The loaded table, per data source
public func tableName(_ dataSourceId: Id) -> String {
    quoteIdent("ds_" + dataSourceId.string)
}

/// The view with the user's type changes, per data source
public func viewName(_ dataSourceId: Id) -> String {
    quoteIdent("dsv_" + dataSourceId.string)
}

/// The DuckDB type we cast to when the user changes a field's data type
public func sqlType(for dataType: DataType) -> String {
    switch dataType {
    case .string: "VARCHAR"
    case .integer: "BIGINT"
    case .float: "DOUBLE"
    case .boolean: "BOOLEAN"
    case .date: "DATE"
    case .datetime: "TIMESTAMP"
    }
}
