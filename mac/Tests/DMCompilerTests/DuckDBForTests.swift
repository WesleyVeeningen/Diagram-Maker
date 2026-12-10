import DMCore
import DMSpec
import Foundation

// Runs the compiler's SQL on native DuckDB, for the assemble goldens. DMQuery (#85) will own the
// engine inside the app; this is the smallest thing that lets #86 check its SQL against real
// DuckDB without waiting for it: the `duckdb` command line tool (`brew install duckdb`), one
// process per query, loaded the way the web test loads it (`src/compiler/duckdbTesting.ts`).
//
// DMCompiler never imports DuckDB. The tests find the tool in `DUCKDB_PATH`, then on the usual
// install paths. Without it the run-on-DuckDB tests are skipped, unless `DM_REQUIRE_DUCKDB=1`,
// which turns a missing tool into a failure (for CI).
enum DuckDB {
    static let executable: URL? = {
        let environment = ProcessInfo.processInfo.environment
        var candidates: [String] = []
        if let path = environment["DUCKDB_PATH"] { candidates.append(path) }
        candidates += ["/opt/homebrew/bin/duckdb", "/usr/local/bin/duckdb"]
        for directory in (environment["PATH"] ?? "").split(separator: ":") {
            candidates.append("\(directory)/duckdb")
        }
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
            .map { URL(fileURLWithPath: $0) }
    }()

    static var required: Bool { ProcessInfo.processInfo.environment["DM_REQUIRE_DUCKDB"] == "1" }

    struct Failure: Error, CustomStringConvertible {
        var description: String
    }

    private static let sqlTypes: [DataType: String] = [
        .string: "VARCHAR", .integer: "INTEGER", .float: "DOUBLE", .boolean: "BOOLEAN",
        .date: "DATE", .datetime: "TIMESTAMP",
    ]

    /// `fixtures/orders.csv` as table `ds_orders` typed the way the data source says, with the
    /// view `dsv_orders` over it (every column field by its id), then `sql`. The rows come back as
    /// objects, dates as ISO text.
    static func rows(of sql: String, dataSource: DataSource) throws -> [JSONValue] {
        guard let executable else { throw Failure(description: "duckdb is not installed") }
        let columns = dataSource.fields.compactMap {
            field -> (id: String, column: String, type: String)? in
            guard case .column(let column) = field else { return nil }
            return (field.id.string, column.column.string, sqlTypes[field.dataType] ?? "VARCHAR")
        }
        let typed = columns.map { "'\($0.column)': '\($0.type)'" }.joined(separator: ", ")
        let view = columns.map { "\"\($0.column)\" AS \"\($0.id)\"" }.joined(separator: ", ")
        let csv = Fixtures.url("orders.csv").path
        let script = """
            CREATE TABLE ds_orders AS SELECT * FROM read_csv('\(csv)', header = true, columns = {\(typed)});
            CREATE VIEW dsv_orders AS SELECT \(view) FROM ds_orders;
            \(sql);
            """

        let process = Process()
        process.executableURL = executable
        process.arguments = ["-json", ":memory:", "-c", script]
        let output = Pipe()
        let errors = Pipe()
        process.standardOutput = output
        process.standardError = errors
        try process.run()
        // Read before waiting, so a full pipe can't block the child
        let data = output.fileHandleForReading.readDataToEndOfFile()
        let errorData = errors.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw Failure(description: String(decoding: errorData, as: UTF8.self))
        }

        let text = String(decoding: data, as: UTF8.self).trimmingCharacters(
            in: .whitespacesAndNewlines)
        // A query without rows prints nothing in JSON mode
        if text.isEmpty { return [] }
        guard case .array(let rows) = try JSONParser.parse(text) else {
            throw Failure(description: "duckdb printed something that is not a list of rows")
        }
        return rows.map(isoTimestamps)
    }

    /// The web reads a TIMESTAMP as `2024-02-29T00:00:00`; the CLI prints `2024-02-29 00:00:00`
    private static func isoTimestamps(_ row: JSONValue) -> JSONValue {
        guard case .object(var record) = row else { return row }
        for entry in record.entries {
            guard case .string(let text) = entry.value else { continue }
            let value = text.string
            let shape = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/
            if value.firstMatch(of: shape) != nil {
                record[entry.key] = .string(String(value.prefix(19)).replacing(" ", with: "T"))
            }
        }
        return .object(record)
    }
}
