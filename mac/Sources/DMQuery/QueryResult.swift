/// Which rows of a column have a value. A bit per row, set when the row is valid. `nil` words
/// mean every row is valid, which is the common case and costs nothing.
public struct Validity: Hashable, Sendable {
    public private(set) var words: [UInt64]?
    public private(set) var count: Int

    public init(allValid count: Int) {
        self.words = nil
        self.count = count
    }

    public func isValid(_ row: Int) -> Bool {
        guard let words else { return true }
        return words[row >> 6] & (1 << UInt64(row & 63)) != 0
    }

    public var nullCount: Int {
        guard let words else { return 0 }
        var valid = 0
        for word in words { valid += word.nonzeroBitCount }
        // Bits past the last row are never set
        return count - valid
    }

    /// Appends a row. The bitmap is only made when the first null shows up.
    mutating func append(valid: Bool) {
        if words == nil {
            guard !valid else {
                count += 1
                return
            }
            // Everything so far was valid
            var all = [UInt64](repeating: ~0, count: (count + 63) >> 6)
            if count & 63 != 0 { all[all.count - 1] = (1 << UInt64(count & 63)) - 1 }
            words = all
        }
        if count & 63 == 0 { words!.append(0) }
        if valid { words![count >> 6] |= 1 << UInt64(count & 63) }
        count += 1
    }
}

/// Text of a column, each distinct value once. `indices[row]` points into `dictionary`, and is -1
/// for a null row (an all-null column has an empty dictionary). Values are kept as DuckDB sent
/// them: two strings that differ only in Unicode normalisation stay two entries, as they do on
/// the web.
public struct StringBuffer: Hashable, Sendable {
    public var indices: [Int32]
    public var dictionary: [String]

    /// The row's text, or "" for a null row: read `Column.validity` to tell
    public subscript(row: Int) -> String {
        let index = Int(indices[row])
        return dictionary.indices.contains(index) ? dictionary[index] : ""
    }
}

/// The values of one column as one typed, contiguous buffer. A null row holds a zero (or a -1
/// string index); read `Column.validity` to tell.
public enum ColumnData: Hashable, Sendable {
    case boolean([Bool])
    /// TINYINT up to BIGINT, their unsigned twins, and a HUGEINT (so every integer `SUM`) that
    /// fits 64 bits
    case int64([Int64])
    /// DOUBLE and FLOAT. Also an integer or DECIMAL column holding a value 64 bits can't.
    case double([Double])
    /// A DECIMAL whose values fit 64 bits: the value is `unscaled[row] / 10^scale`
    case decimal(unscaled: [Int64], scale: Int)
    case string(StringBuffer)
    /// Days since 1970-01-01
    case date([Int32])
    /// Microseconds since 1970-01-01 00:00:00 (UTC for TIMESTAMPTZ)
    case timestamp([Int64])
}

public struct Column: Hashable, Sendable {
    public var name: String
    /// DuckDB's name for the type, like `BIGINT` or `DECIMAL(18,3)`
    public var sqlType: String
    public var data: ColumnData
    public var validity: Validity

    public var rowCount: Int { validity.count }

    public func isValid(_ row: Int) -> Bool { validity.isValid(row) }
}

public struct QueryResult: Sendable {
    public var columns: [Column]
    public var rowCount: Int
    public var elapsed: Duration

    public func column(named name: String) -> Column? {
        columns.first { $0.name == name }
    }
}

extension Column {
    /// One value as text, for tests and logs. Null is `nil`.
    public func text(at row: Int) -> String? {
        guard isValid(row) else { return nil }
        switch data {
        case .boolean(let values): return values[row] ? "true" : "false"
        case .int64(let values): return String(values[row])
        case .double(let values): return String(values[row])
        case .decimal(let unscaled, let scale):
            let value = unscaled[row]
            guard scale > 0 else { return String(value) }
            var digits = String(value.magnitude)
            if digits.count <= scale {
                digits = String(repeating: "0", count: scale - digits.count + 1) + digits
            }
            digits.insert(".", at: digits.index(digits.endIndex, offsetBy: -scale))
            return (value < 0 ? "-" : "") + digits
        case .string(let buffer): return buffer[row]
        case .date(let values): return String(values[row])
        case .timestamp(let values): return String(values[row])
        }
    }
}
