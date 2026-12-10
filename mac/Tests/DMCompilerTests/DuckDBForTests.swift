import DMCore
import DMQuery
import DMSpec
import Foundation

// Runs the compiler's SQL on the native engine (DMQuery, #85), for the assemble goldens. Only the
// tests import it: DMCompiler never imports DuckDB. The orders file is loaded by the engine's
// own loader into `ds_orders` and the view `dsv_orders`, which is what the compiler reads.
enum DuckDB {
    /// `fixtures/orders.csv` loaded, then `sql` run. The rows come back as the JSON objects the
    /// goldens hold, dates as ISO text.
    static func rows(of sql: String) async throws -> [JSONValue] {
        let engine = try DuckDBEngine()
        do {
            _ = try await engine.loadDataSource(
                .url(Fixtures.url("orders.csv")), options: LoadOptions(id: "orders"))
            let result = try await engine.run(sql, tag: "test:marks")
            await engine.close()
            return objects(result)
        } catch {
            await engine.close()
            throw error
        }
    }

    private static func objects(_ result: QueryResult) -> [JSONValue] {
        (0..<result.rowCount).map { row in
            var record = OrderedRecord<JSONValue>()
            for column in result.columns { record[column.name] = value(column, row) }
            return .object(record)
        }
    }

    private static func value(_ column: Column, _ row: Int) -> JSONValue {
        guard column.isValid(row) else { return .null }
        switch column.data {
        case .boolean(let values): return .bool(values[row])
        case .int64(let values): return .number(Double(values[row]))
        case .double(let values): return .number(values[row])
        case .decimal(let unscaled, let scale):
            return .number(Double(unscaled[row]) / pow(10, Double(scale)))
        case .string(let buffer): return .string(buffer[row])
        case .date(let days): return .string(CivilDate(daysSinceEpoch: Int(days[row])).iso)
        case .timestamp(let micros):
            let seconds = Int(micros[row] / 1_000_000)
            let day = CivilDate(daysSinceEpoch: Int((Double(seconds) / 86400).rounded(.down)))
            let rest = seconds - day.daysSinceEpoch * 86400
            let clock = String(
                format: "%02d:%02d:%02d", rest / 3600, rest % 3600 / 60, rest % 60)
            return .string("\(day.iso)T\(clock)")
        }
    }
}
