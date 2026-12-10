/// What went wrong talking to DuckDB. Cancelling a query is not an error: it throws Swift's
/// `CancellationError`, so callers handle it the usual way.
public enum DuckDBError: Error, Hashable, Sendable, CustomStringConvertible {
    /// DuckDB refused to start (a bad setting, an unusable folder)
    case openFailed(String)
    /// A statement failed. The message is DuckDB's own, like `Catalog Error: Table … does not exist`.
    case query(String)
    /// A result column has a type the app has no buffer for (TIME, INTERVAL, UUID, BLOB, lists, …).
    /// Cast it to VARCHAR in the SQL.
    case unsupportedColumnType(column: String, type: String)
    /// A column field names a column the loaded file does not have
    case columnNotLoaded(String)
    /// The engine was closed
    case closed
    /// A file that is not a CSV, Parquet or JSON file
    case unsupportedFile(String)
    /// The working folder, a file clone or a file read failed
    case file(String)

    public var description: String {
        switch self {
        case .openFailed(let message): "Could not start DuckDB: \(message)"
        case .query(let message): message
        case .unsupportedColumnType(let column, let type):
            "Column \"\(column)\" has the type \(type), which cannot be read. Cast it to VARCHAR."
        case .columnNotLoaded(let column): "Column \"\(column)\" is not in the loaded file"
        case .closed: "The query engine is closed"
        case .unsupportedFile(let name): "\"\(name)\" is not a CSV, Parquet or JSON file"
        case .file(let message): message
        }
    }
}
