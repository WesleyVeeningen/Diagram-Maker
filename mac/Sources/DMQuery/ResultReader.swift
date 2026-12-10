import CDuckDB

// Copies a DuckDB result into `Column`s, one pass over its data chunks. Values are read straight
// from the vectors' memory into Swift arrays; nothing goes through a per-value C call.

/// Dictionary of distinct strings, keyed by their bytes. A `String` key would merge values
/// that only differ in Unicode normalisation, so the table works on raw bytes.
private struct StringInterner {
    private var bytes: [UInt8] = []
    private var offsets: [Int] = [0]
    private var slots = [Int32](repeating: -1, count: 64)

    var entries: Int { offsets.count - 1 }

    private static func hash(_ buffer: UnsafeRawBufferPointer) -> Int {
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in buffer {
            hash = (hash ^ UInt64(byte)) &* 0x0000_0100_0000_01b3
        }
        return Int(truncatingIfNeeded: hash ^ (hash >> 32))
    }

    private func entryEquals(_ entry: Int, _ buffer: UnsafeRawBufferPointer) -> Bool {
        let start = offsets[entry]
        guard offsets[entry + 1] - start == buffer.count else { return false }
        return bytes.withUnsafeBytes { stored in
            buffer.count == 0
                || memcmp(stored.baseAddress! + start, buffer.baseAddress!, buffer.count) == 0
        }
    }

    mutating func intern(_ buffer: UnsafeRawBufferPointer) -> Int32 {
        let mask = slots.count - 1
        var slot = Self.hash(buffer) & mask
        while slots[slot] >= 0 {
            if entryEquals(Int(slots[slot]), buffer) { return slots[slot] }
            slot = (slot + 1) & mask
        }
        let entry = Int32(entries)
        bytes.append(contentsOf: buffer)
        offsets.append(bytes.count)
        slots[slot] = entry
        if entries * 2 > slots.count { grow() }
        return entry
    }

    private mutating func grow() {
        slots = [Int32](repeating: -1, count: slots.count * 2)
        let mask = slots.count - 1
        for entry in 0..<entries {
            let range = offsets[entry]..<offsets[entry + 1]
            var slot = bytes[range].withUnsafeBytes { Self.hash($0) } & mask
            while slots[slot] >= 0 { slot = (slot + 1) & mask }
            slots[slot] = Int32(entry)
        }
    }

    var dictionary: [String] {
        (0..<entries).map { String(decoding: bytes[offsets[$0]..<offsets[$0 + 1]], as: UTF8.self) }
    }
}

private struct ColumnBuilder {
    enum Kind {
        case boolean
        case signed(Int)  // byte width
        case unsigned(Int)
        case hugeint, uhugeint
        case float, double
        case decimal(storage: duckdb_type, scale: Int)
        case string
        case date
        case timestamp(unitsPerMicrosecond: Int64, microsecondsPerUnit: Int64)
        case allNull
    }

    let name: String
    let sqlType: String
    let kind: Kind
    var validity = Validity(allValid: 0)
    var bools: [Bool] = []
    var ints: [Int64] = []
    /// Set once a value did not fit 64 bits: from then on the column is doubles
    var doubles: [Double]?
    var dates: [Int32] = []
    var strings = StringInterner()
    var stringIndices: [Int32] = []

    init(name: String, sqlType: String, kind: Kind) {
        self.name = name
        self.sqlType = sqlType
        self.kind = kind
    }

    private var scale: Int {
        if case .decimal(_, let scale) = kind { return scale }
        return 0
    }

    /// One value that 64-bit integers can't hold: switch the column to doubles
    private mutating func widen() {
        guard doubles == nil else { return }
        let divisor = pow10(scale)
        doubles = ints.map { Double($0) / divisor }
        ints = []
    }

    private func pow10(_ exponent: Int) -> Double {
        var result = 1.0
        for _ in 0..<exponent { result *= 10 }
        return result
    }

    private mutating func appendInt(_ value: Int64) {
        if doubles != nil {
            doubles!.append(Double(value) / pow10(scale))
        } else {
            ints.append(value)
        }
    }

    private mutating func appendWide(_ value: Double) {
        widen()
        doubles!.append(value / pow10(scale))
    }

    private mutating func appendNull() {
        validity.append(valid: false)
        switch kind {
        case .boolean: bools.append(false)
        case .string: stringIndices.append(-1)
        case .date: dates.append(0)
        case .allNull: break
        case .float, .double: doubles!.append(0)
        default: if doubles != nil { doubles!.append(0) } else { ints.append(0) }
        }
    }

    private mutating func appendValid() { validity.append(valid: true) }

    mutating func append(
        data: UnsafeMutableRawPointer, validityMask: UnsafeMutablePointer<UInt64>?, rows: Int
    ) {
        func isValid(_ row: Int) -> Bool {
            guard let validityMask else { return true }
            return validityMask[row >> 6] & (1 << UInt64(row & 63)) != 0
        }
        switch kind {
        case .allNull:
            for _ in 0..<rows { validity.append(valid: false) }
        case .boolean:
            let values = data.assumingMemoryBound(to: UInt8.self)
            for row in 0..<rows {
                if isValid(row) {
                    appendValid()
                    bools.append(values[row] != 0)
                } else {
                    appendNull()
                }
            }
        case .signed(let width):
            readIntegers(data, rows, isValid, width: width, signed: true)
        case .unsigned(let width):
            readIntegers(data, rows, isValid, width: width, signed: false)
        case .float:
            let values = data.assumingMemoryBound(to: Float.self)
            for row in 0..<rows {
                if isValid(row) {
                    appendValid()
                    doubles!.append(Double(values[row]))
                } else {
                    appendNull()
                }
            }
        case .double:
            let values = data.assumingMemoryBound(to: Double.self)
            for row in 0..<rows {
                if isValid(row) {
                    appendValid()
                    doubles!.append(values[row])
                } else {
                    appendNull()
                }
            }
        case .hugeint:
            let values = data.assumingMemoryBound(to: duckdb_hugeint.self)
            for row in 0..<rows {
                guard isValid(row) else {
                    appendNull()
                    continue
                }
                appendValid()
                appendHuge(values[row])
            }
        case .uhugeint:
            let values = data.assumingMemoryBound(to: duckdb_uhugeint.self)
            for row in 0..<rows {
                guard isValid(row) else {
                    appendNull()
                    continue
                }
                appendValid()
                let value = values[row]
                if value.upper == 0, value.lower <= UInt64(Int64.max) {
                    appendInt(Int64(value.lower))
                } else {
                    appendWide(
                        Double(value.upper) * 18_446_744_073_709_551_616 + Double(value.lower))
                }
            }
        case .decimal(let storage, _):
            readDecimal(data, rows, isValid, storage: storage)
        case .string:
            let values = data.assumingMemoryBound(to: duckdb_string_t.self)
            for row in 0..<rows {
                guard isValid(row) else {
                    appendNull()
                    continue
                }
                appendValid()
                var value = values[row]
                let length = Int(duckdb_string_t_length(value))
                let pointer = UnsafeRawPointer(duckdb_string_t_data(&value))
                let buffer = UnsafeRawBufferPointer(start: pointer, count: length)
                stringIndices.append(strings.intern(buffer))
            }
        case .date:
            let values = data.assumingMemoryBound(to: Int32.self)
            for row in 0..<rows {
                if isValid(row) {
                    appendValid()
                    dates.append(values[row])
                } else {
                    appendNull()
                }
            }
        case .timestamp(let perMicrosecond, let microsecondsPerUnit):
            let values = data.assumingMemoryBound(to: Int64.self)
            for row in 0..<rows {
                guard isValid(row) else {
                    appendNull()
                    continue
                }
                appendValid()
                var value = values[row]
                if microsecondsPerUnit != 1 { value = value &* microsecondsPerUnit }
                if perMicrosecond != 1 {
                    // Nanoseconds to microseconds, rounding toward the past
                    value =
                        value >= 0
                        ? value / perMicrosecond : -((-value + perMicrosecond - 1) / perMicrosecond)
                }
                ints.append(value)
            }
        }
    }

    private mutating func appendHuge(_ value: duckdb_hugeint) {
        let low = Int64(bitPattern: value.lower)
        if (value.upper == 0 && low >= 0) || (value.upper == -1 && low < 0) {
            appendInt(low)
        } else {
            appendWide(Double(value.upper) * 18_446_744_073_709_551_616 + Double(value.lower))
        }
    }

    private mutating func readIntegers(
        _ data: UnsafeMutableRawPointer, _ rows: Int, _ isValid: (Int) -> Bool, width: Int,
        signed: Bool
    ) {
        func load(_ row: Int) -> Int64 {
            switch (width, signed) {
            case (1, true): Int64(data.assumingMemoryBound(to: Int8.self)[row])
            case (2, true): Int64(data.assumingMemoryBound(to: Int16.self)[row])
            case (4, true): Int64(data.assumingMemoryBound(to: Int32.self)[row])
            case (8, true): data.assumingMemoryBound(to: Int64.self)[row]
            case (1, false): Int64(data.assumingMemoryBound(to: UInt8.self)[row])
            case (2, false): Int64(data.assumingMemoryBound(to: UInt16.self)[row])
            case (4, false): Int64(data.assumingMemoryBound(to: UInt32.self)[row])
            default: Int64(bitPattern: data.assumingMemoryBound(to: UInt64.self)[row])
            }
        }
        let unsigned64 = !signed && width == 8
        for row in 0..<rows {
            guard isValid(row) else {
                appendNull()
                continue
            }
            appendValid()
            let value = load(row)
            if unsigned64, value < 0 {
                appendWide(Double(UInt64(bitPattern: value)))
            } else {
                appendInt(value)
            }
        }
    }

    private mutating func readDecimal(
        _ data: UnsafeMutableRawPointer, _ rows: Int, _ isValid: (Int) -> Bool,
        storage: duckdb_type
    ) {
        for row in 0..<rows {
            guard isValid(row) else {
                appendNull()
                continue
            }
            appendValid()
            switch storage {
            case DUCKDB_TYPE_SMALLINT:
                appendInt(Int64(data.assumingMemoryBound(to: Int16.self)[row]))
            case DUCKDB_TYPE_INTEGER:
                appendInt(Int64(data.assumingMemoryBound(to: Int32.self)[row]))
            case DUCKDB_TYPE_BIGINT: appendInt(data.assumingMemoryBound(to: Int64.self)[row])
            case DUCKDB_TYPE_HUGEINT:
                appendHuge(data.assumingMemoryBound(to: duckdb_hugeint.self)[row])
            default: appendInt(Int64(data.assumingMemoryBound(to: Int8.self)[row]))
            }
        }
    }

    func finish() -> Column {
        let data: ColumnData
        switch kind {
        case .boolean: data = .boolean(bools)
        case .string:
            data = .string(StringBuffer(indices: stringIndices, dictionary: strings.dictionary))
        case .date: data = .date(dates)
        case .timestamp: data = .timestamp(ints)
        case .allNull:
            data = .string(
                StringBuffer(indices: [Int32](repeating: -1, count: validity.count), dictionary: [])
            )
        case .float, .double: data = .double(doubles ?? [])
        case .decimal(_, let scale):
            if let doubles {
                data = .double(doubles)
            } else {
                data = .decimal(unscaled: ints, scale: scale)
            }
        default:
            if let doubles { data = .double(doubles) } else { data = .int64(ints) }
        }
        return Column(name: name, sqlType: sqlType, data: data, validity: validity)
    }
}

extension DuckResult {
    /// Reads every row into columns
    mutating func readColumns() throws(DuckDBError) -> [Column] {
        var builders: [ColumnBuilder] = []
        for index in 0..<columnCount {
            let name = columnName(index)
            let type = columnType(index)
            let decimal = type == DUCKDB_TYPE_DECIMAL ? decimalInfo(index) : nil
            let kind = try Self.builderKind(type, decimal: decimal, column: name)
            let sqlType = Self.sqlTypeName(type, decimal: decimal)
            var builder = ColumnBuilder(name: name, sqlType: sqlType, kind: kind)
            if case .float = kind { builder.doubles = [] }
            if case .double = kind { builder.doubles = [] }
            builders.append(builder)
        }
        while let chunk = nextChunk() {
            let rows = chunk.rowCount
            for index in builders.indices {
                let (data, validity) = chunk.vector(index)
                builders[index].append(data: data, validityMask: validity, rows: rows)
            }
        }
        return builders.map { $0.finish() }
    }

    private static func builderKind(
        _ type: duckdb_type, decimal: (width: Int, scale: Int, storage: duckdb_type)?,
        column: String
    ) throws(DuckDBError) -> ColumnBuilder.Kind {
        switch type {
        case DUCKDB_TYPE_BOOLEAN: return .boolean
        case DUCKDB_TYPE_TINYINT: return .signed(1)
        case DUCKDB_TYPE_SMALLINT: return .signed(2)
        case DUCKDB_TYPE_INTEGER: return .signed(4)
        case DUCKDB_TYPE_BIGINT: return .signed(8)
        case DUCKDB_TYPE_UTINYINT: return .unsigned(1)
        case DUCKDB_TYPE_USMALLINT: return .unsigned(2)
        case DUCKDB_TYPE_UINTEGER: return .unsigned(4)
        case DUCKDB_TYPE_UBIGINT: return .unsigned(8)
        case DUCKDB_TYPE_HUGEINT: return .hugeint
        case DUCKDB_TYPE_UHUGEINT: return .uhugeint
        case DUCKDB_TYPE_FLOAT: return .float
        case DUCKDB_TYPE_DOUBLE: return .double
        case DUCKDB_TYPE_DECIMAL:
            return .decimal(storage: decimal!.storage, scale: decimal!.scale)
        case DUCKDB_TYPE_VARCHAR: return .string
        case DUCKDB_TYPE_DATE: return .date
        case DUCKDB_TYPE_TIMESTAMP, DUCKDB_TYPE_TIMESTAMP_TZ:
            return .timestamp(unitsPerMicrosecond: 1, microsecondsPerUnit: 1)
        case DUCKDB_TYPE_TIMESTAMP_S:
            return .timestamp(unitsPerMicrosecond: 1, microsecondsPerUnit: 1_000_000)
        case DUCKDB_TYPE_TIMESTAMP_MS:
            return .timestamp(unitsPerMicrosecond: 1, microsecondsPerUnit: 1000)
        case DUCKDB_TYPE_TIMESTAMP_NS:
            return .timestamp(unitsPerMicrosecond: 1000, microsecondsPerUnit: 1)
        case DUCKDB_TYPE_SQLNULL: return .allNull
        default:
            throw .unsupportedColumnType(column: column, type: sqlTypeName(type, decimal: nil))
        }
    }

    /// DuckDB's name for a type, as `DESCRIBE` prints it
    private static func sqlTypeName(
        _ type: duckdb_type, decimal: (width: Int, scale: Int, storage: duckdb_type)?
    ) -> String {
        switch type {
        case DUCKDB_TYPE_BOOLEAN: "BOOLEAN"
        case DUCKDB_TYPE_TINYINT: "TINYINT"
        case DUCKDB_TYPE_SMALLINT: "SMALLINT"
        case DUCKDB_TYPE_INTEGER: "INTEGER"
        case DUCKDB_TYPE_BIGINT: "BIGINT"
        case DUCKDB_TYPE_UTINYINT: "UTINYINT"
        case DUCKDB_TYPE_USMALLINT: "USMALLINT"
        case DUCKDB_TYPE_UINTEGER: "UINTEGER"
        case DUCKDB_TYPE_UBIGINT: "UBIGINT"
        case DUCKDB_TYPE_HUGEINT: "HUGEINT"
        case DUCKDB_TYPE_UHUGEINT: "UHUGEINT"
        case DUCKDB_TYPE_FLOAT: "FLOAT"
        case DUCKDB_TYPE_DOUBLE: "DOUBLE"
        case DUCKDB_TYPE_DECIMAL: "DECIMAL(\(decimal?.width ?? 0),\(decimal?.scale ?? 0))"
        case DUCKDB_TYPE_VARCHAR: "VARCHAR"
        case DUCKDB_TYPE_DATE: "DATE"
        case DUCKDB_TYPE_TIMESTAMP: "TIMESTAMP"
        case DUCKDB_TYPE_TIMESTAMP_S: "TIMESTAMP_S"
        case DUCKDB_TYPE_TIMESTAMP_MS: "TIMESTAMP_MS"
        case DUCKDB_TYPE_TIMESTAMP_NS: "TIMESTAMP_NS"
        case DUCKDB_TYPE_TIMESTAMP_TZ: "TIMESTAMP WITH TIME ZONE"
        case DUCKDB_TYPE_SQLNULL: "NULL"
        case DUCKDB_TYPE_TIME: "TIME"
        case DUCKDB_TYPE_INTERVAL: "INTERVAL"
        case DUCKDB_TYPE_BLOB: "BLOB"
        case DUCKDB_TYPE_UUID: "UUID"
        case DUCKDB_TYPE_LIST: "LIST"
        case DUCKDB_TYPE_STRUCT: "STRUCT"
        case DUCKDB_TYPE_MAP: "MAP"
        case DUCKDB_TYPE_ENUM: "ENUM"
        default: "UNKNOWN"
        }
    }
}
