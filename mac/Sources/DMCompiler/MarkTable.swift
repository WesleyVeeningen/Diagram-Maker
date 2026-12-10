import DMCore
import DMSpec

// The query result as columns, not rows (architecture.md §4: "a million marks as dictionaries
// would be the slowest thing in the app"). `assemble` reads a `MarkTable` and keeps the marks of
// its grid in one, so the renderer can walk typed buffers.

/// One result column: a name and typed values, plus which rows hold a value
public struct ResultColumn: Sendable {
    public enum Data: Sendable {
        case number([Double])
        /// Text and dates (ISO strings, like the spec's `Scalar`)
        case text([String])
        case bool([Bool])
        /// A column that mixes types. Only the Measure Values column can: it reads a different
        /// measure on every row.
        case mixed([Scalar])
    }

    public var name: String
    public var data: Data
    /// `nil` when every row has a value; otherwise one flag per row, false for null
    public var valid: [Bool]?

    public init(name: String, data: Data, valid: [Bool]? = nil) {
        self.name = name
        self.data = data
        self.valid = valid
    }

    public var count: Int {
        switch data {
        case .number(let values): values.count
        case .text(let values): values.count
        case .bool(let values): values.count
        case .mixed(let values): values.count
        }
    }

    public func scalar(at row: Int) -> Scalar {
        if let valid, !valid[row] { return .null }
        switch data {
        case .number(let values): return .number(values[row])
        case .text(let values): return .string(JSString(values[row]))
        case .bool(let values): return .bool(values[row])
        case .mixed(let values): return values[row]
        }
    }

    /// The same column with only these rows, in this order
    func selecting(rows: [Int]) -> ResultColumn {
        let valid = valid.map { flags in rows.map { flags[$0] } }
        switch data {
        case .number(let values):
            return .init(name: name, data: .number(rows.map { values[$0] }), valid: valid)
        case .text(let values):
            return .init(name: name, data: .text(rows.map { values[$0] }), valid: valid)
        case .bool(let values):
            return .init(name: name, data: .bool(rows.map { values[$0] }), valid: valid)
        case .mixed(let values):
            return .init(name: name, data: .mixed(rows.map { values[$0] }), valid: valid)
        }
    }
}

/// Named columns of equal length
public struct MarkTable: Sendable {
    public private(set) var columns: [ResultColumn]
    public let rowCount: Int
    private var indexByName: [String: Int]

    public init(columns: [ResultColumn], rowCount: Int? = nil) {
        let count = rowCount ?? columns.first?.count ?? 0
        precondition(columns.allSatisfy { $0.count == count }, "Columns of a table share a length")
        self.columns = columns
        self.rowCount = count
        var index: [String: Int] = [:]
        for (position, column) in columns.enumerated() { index[column.name] = position }
        indexByName = index
    }

    public func index(of name: String) -> Int? { indexByName[name] }

    public func column(named name: String) -> ResultColumn? {
        indexByName[name].map { columns[$0] }
    }

    /// The value of a column on a row. A column the result doesn't have reads as null, like
    /// `row[name] ?? null` on the web.
    public func scalar(_ name: String, at row: Int) -> Scalar {
        guard let position = indexByName[name] else { return .null }
        return columns[position].scalar(at: row)
    }

    /// The same table with only these rows, in this order
    func selecting(rows: [Int]) -> MarkTable {
        MarkTable(columns: columns.map { $0.selecting(rows: rows) }, rowCount: rows.count)
    }

    /// One row per measure: Measure Names says which, Measure Values holds the value. Rows stay
    /// together: every mark is followed by its other measures.
    func unpivoted(_ measures: [MeasureValuesMember]) -> MarkTable {
        let measureCount = measures.count
        let repeated: [Int] = (0..<rowCount).flatMap { row in
            [Int](repeating: row, count: measureCount)
        }
        var result = selecting(rows: repeated)

        let names = ResultColumn(
            name: measureNamesColumn,
            data: .text((0..<rowCount).flatMap { _ in measures.map { $0.pill.string } }))

        // All-number measures keep a typed buffer
        let sources = measures.map { column(named: $0.column) }
        let allNumbers = sources.allSatisfy { source in
            if case .number = source?.data { return true }
            return false
        }
        let values: ResultColumn
        if allNumbers && measureCount > 0 {
            var numbers: [Double] = []
            var valid: [Bool] = []
            numbers.reserveCapacity(rowCount * measureCount)
            for row in 0..<rowCount {
                for source in sources {
                    guard let source, case .number(let buffer) = source.data else { continue }
                    let present = source.valid?[row] ?? true
                    numbers.append(present ? buffer[row] : 0)
                    valid.append(present)
                }
            }
            values = ResultColumn(
                name: measureValuesColumn, data: .number(numbers),
                valid: valid.contains(false) ? valid : nil)
        } else {
            let scalars: [Scalar] = (0..<rowCount).flatMap { row in
                sources.map { $0?.scalar(at: row) ?? .null }
            }
            values = ResultColumn(name: measureValuesColumn, data: .mixed(scalars))
        }

        // A column the query already had under these names is replaced, like the object spread
        let generated = [names, values]
        var columns = result.columns.filter { column in
            !generated.contains { $0.name == column.name }
        }
        columns.append(contentsOf: generated)
        result = MarkTable(columns: columns, rowCount: rowCount * measureCount)
        return result
    }
}
