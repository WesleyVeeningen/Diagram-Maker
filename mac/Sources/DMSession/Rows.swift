import DMCompiler
import DMCore
import DMQuery
import DMSpec
import Foundation

// A DuckDB result as the mark table `assemble` reads (port of src/ui/canvas/rows.ts): numbers as
// doubles, dates as ISO text, like the web's rows. Column by column, never a dictionary per row.

/// The rows of a query, as columns
nonisolated func markTable(_ result: QueryResult) -> MarkTable {
    MarkTable(columns: result.columns.map(resultColumn), rowCount: result.rowCount)
}

nonisolated private func resultColumn(_ column: Column) -> ResultColumn {
    let count = column.rowCount
    let valid: [Bool]? =
        column.validity.nullCount == 0 ? nil : (0..<count).map { column.isValid($0) }
    let data: ResultColumn.Data
    switch column.data {
    case .boolean(let values): data = .bool(values)
    case .int64(let values): data = .number(values.map(Double.init))
    case .double(let values): data = .number(values)
    case .decimal(let unscaled, let scale):
        let divisor = pow(10, Double(scale))
        data = .number(unscaled.map { Double($0) / divisor })
    case .string(let buffer):
        // A null row's index is -1: the subscript reads it as "", and `valid` marks it null
        data = .text(buffer.indices.indices.map { buffer[$0] })
    case .date(let days):
        data = .text(days.map { CivilDate(daysSinceEpoch: Int($0)).iso })
    case .timestamp(let micros): data = .text(micros.map(isoDateTime))
    }
    return ResultColumn(name: column.name, data: data, valid: valid)
}

/// Microseconds since the epoch as `YYYY-MM-DDTHH:MM:SS`, like `toISOString().slice(0, 19)`
nonisolated private func isoDateTime(_ micros: Int64) -> String {
    let seconds = Int((Double(micros) / 1_000_000).rounded(.down))
    let days = Int((Double(seconds) / 86_400).rounded(.down))
    let rest = seconds - days * 86_400
    let clock = String(format: "%02d:%02d:%02d", rest / 3600, rest % 3600 / 60, rest % 60)
    return "\(CivilDate(daysSinceEpoch: days).iso)T\(clock)"
}
