import DMQuery
import Foundation
import PostgresNIO

// Postgres rows -> typed DuckDB columns (port of server/src/arrow.ts). Nothing is guessed: each
// column's type, from the catalog, picks the DuckDB type, and the extract's SELECT casts the
// column to the one type the reader expects in binary. A domain arrives as its base type;
// everything without a reader of its own (uuid, json, intervals, arrays) arrives as Postgres
// writes it in text, under `DateStyle ISO` and `TimeZone UTC`.

/// How one column travels
enum ColumnPlan: Hashable, Sendable {
    case boolean
    /// int2 and int4
    case integer
    case bigint
    /// float4: read as the float it is, then as its shortest decimal, so 0.1 stays 0.1
    case real
    case double
    /// numeric: sent as text and read as a double, like DuckDB reads money and ratios
    case numeric
    case date
    /// timestamp, and timestamptz in UTC
    case timestamp
    case text

    /// Type OIDs from pg_type.dat (stable across Postgres versions)
    init(typeOid: UInt32) {
        switch typeOid {
        case 16: self = .boolean
        case 21, 23: self = .integer
        case 20: self = .bigint
        case 700: self = .real
        case 701: self = .double
        case 1700: self = .numeric
        case 1082: self = .date
        case 1114, 1184: self = .timestamp
        default: self = .text
        }
    }

    /// What the SELECT casts the column to, so its binary form is known
    var wireType: String {
        switch self {
        case .boolean: "pg_catalog.bool"
        case .integer: "pg_catalog.int4"
        case .bigint: "pg_catalog.int8"
        case .real: "pg_catalog.float4"
        case .double: "pg_catalog.float8"
        case .numeric, .text: "pg_catalog.text"
        case .date: "pg_catalog.date"
        // A timestamptz becomes the UTC wall time, the session's time zone being UTC
        case .timestamp: "pg_catalog.timestamp"
        }
    }

    /// The column's type in DuckDB
    var appendType: AppendType {
        switch self {
        case .boolean: .boolean
        case .integer: .integer
        case .bigint: .bigint
        case .real, .double, .numeric: .double
        case .date: .date
        case .timestamp: .timestamp
        case .text: .varchar
        }
    }
}

/// Postgres counts days and microseconds from 2000-01-01, DuckDB from 1970-01-01
private let daysFrom1970To2000: Int32 = 10_957
private let microsFrom1970To2000: Int64 = 946_684_800_000_000
/// 0001-01-01: earlier dates are BC, which Postgres writes with a suffix the web app reads as
/// null; the Mac does the same
private let firstDay: Int32 = -719_162
private let firstMicro: Int64 = -62_135_596_800_000_000

/// One column of the batch being read
struct ColumnBuilder {
    let plan: ColumnPlan
    private var bools: [Bool?] = []
    private var ints: [Int32?] = []
    private var longs: [Int64?] = []
    private var doubles: [Double?] = []
    private var texts: [String?] = []

    init(_ plan: ColumnPlan) {
        self.plan = plan
    }

    /// Reads one cell's binary value. Returns its size, for the chunk sizer.
    mutating func append(_ cell: ByteBuffer?) throws(DatabaseError) -> Int {
        guard var bytes = cell else {
            appendNull()
            return 1
        }
        let size = bytes.readableBytes + 4
        switch plan {
        case .boolean:
            bools.append(try read(&bytes, as: UInt8.self) != 0)
        case .integer:
            ints.append(try read(&bytes, as: Int32.self))
        case .bigint:
            longs.append(try read(&bytes, as: Int64.self))
        case .real:
            let value = Float(bitPattern: try read(&bytes, as: UInt32.self))
            doubles.append(Double("\(value)") ?? Double(value))
        case .double:
            doubles.append(Double(bitPattern: try read(&bytes, as: UInt64.self)))
        case .numeric:
            // "NaN", "Infinity" and "-Infinity" read as themselves
            doubles.append(Double(String(buffer: bytes)))
        case .date:
            let days = try read(&bytes, as: Int32.self)
            // ±infinity are Int32's ends
            guard days != .max, days != .min else { return appendNullSized(size) }
            let (since1970, overflow) = days.addingReportingOverflow(daysFrom1970To2000)
            ints.append(overflow || since1970 < firstDay ? nil : since1970)
        case .timestamp:
            let micros = try read(&bytes, as: Int64.self)
            guard micros != .max, micros != .min else { return appendNullSized(size) }
            let (since1970, overflow) = micros.addingReportingOverflow(microsFrom1970To2000)
            longs.append(overflow || since1970 < firstMicro ? nil : since1970)
        case .text:
            texts.append(String(buffer: bytes))
        }
        return size
    }

    private mutating func appendNullSized(_ size: Int) -> Int {
        appendNull()
        return size
    }

    private mutating func appendNull() {
        switch plan {
        case .boolean: bools.append(nil)
        case .integer, .date: ints.append(nil)
        case .bigint, .timestamp: longs.append(nil)
        case .real, .double, .numeric: doubles.append(nil)
        case .text: texts.append(nil)
        }
    }

    /// Exactly one value of exactly this size, or the bytes aren't what the plan expects
    private func read<T: FixedWidthInteger>(_ bytes: inout ByteBuffer, as: T.Type)
        throws(DatabaseError) -> T
    {
        guard bytes.readableBytes == MemoryLayout<T>.size, let value = bytes.readInteger(as: T.self)
        else { throw DatabaseError(.internal, "The database sent a value the app can't read") }
        return value
    }

    func finish() -> AppendColumn {
        switch plan {
        case .boolean: .boolean(bools)
        case .integer: .integer(ints)
        case .date: .date(ints)
        case .bigint: .bigint(longs)
        case .timestamp: .timestamp(longs)
        case .real, .double, .numeric: .double(doubles)
        case .text: .varchar(texts)
        }
    }
}

/// Postgres sends a whole FETCH at once. So a FETCH asks for one row first, then for about
/// `chunkBytes` worth by the widest row so far: a wide row can't make one FETCH gigabytes big
/// (the web's `ChunkSizer`).
struct ChunkSizer {
    static let chunkBytes = 4 * 1024 * 1024
    /// One FETCH holding more than this fails: a row this wide is no table to chart
    static let maxBatchBytes = 256 * 1024 * 1024
    let maxRows: Int
    private var widest = 0
    private var seen = false

    init(maxRows: Int = 10_000) {
        self.maxRows = max(1, maxRows)
    }

    /// Rows to FETCH next, at most `left`
    func next(left: Int) -> Int {
        let rows = seen ? Self.chunkBytes / max(1, widest) : 1
        return max(1, min(rows, maxRows, left))
    }

    mutating func weigh(rowBytes: Int) {
        seen = true
        widest = max(widest, rowBytes)
    }
}
