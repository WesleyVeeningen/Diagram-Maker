import DMCompiler
import DMCore
import DMRender
import DMSpec
import Foundation

// CSV export: the mark table as RFC 4180 text. A port of src/export/csv.ts. Every value is
// written exactly as the query returned it: numbers at full precision (the shortest text that
// reads back as the same number, as JavaScript writes it), dates as the ISO text they already
// are, null as an empty field (an empty string is a quoted "" so the two stay apart), unicode
// as UTF-8.
//
// A file for people to open also guards against formula injection (OWASP "CSV Injection"): a
// text cell that a spreadsheet would read as a formula gets a leading apostrophe.

/// A column to write: its name in the table, and the header text
public struct CSVColumn: Hashable, Sendable {
    public var name: String
    public var caption: String

    public init(name: String, caption: String? = nil) {
        self.name = name
        self.caption = caption ?? name
    }
}

public struct CSVOptions: Hashable, Sendable {
    /// Which columns to write and in what order, with their header text. Defaults to every
    /// column of the table.
    public var columns: [CSVColumn]?
    /// Only these rows of the table, in this order. Defaults to all of them.
    public var rows: [Int]?
    /// Start with a UTF-8 byte order mark, so Excel reads the file as UTF-8. Off by default.
    public var bom: Bool
    /// Put an apostrophe in front of text that a spreadsheet would run as a formula (it starts
    /// with = + - @, a tab or a line break). Only text values and header captions are touched:
    /// numbers never are, so a real -5 stays a number. On for files, off in `csvText` (the exact
    /// values, for code).
    public var escapeFormulas: Bool

    public init(
        columns: [CSVColumn]? = nil, rows: [Int]? = nil, bom: Bool = false,
        escapeFormulas: Bool = true
    ) {
        self.columns = columns
        self.rows = rows
        self.bom = bom
        self.escapeFormulas = escapeFormulas
    }
}

private let newline = "\r\n"

/// The CSV as text (without the byte order mark). Formulas are left as they are unless
/// `options.escapeFormulas` says otherwise: this is the exact values, for code.
public func csvText(_ table: MarkTable, options: CSVOptions = .init(escapeFormulas: false))
    -> String
{
    let columns = options.columns ?? table.columns.map { CSVColumn(name: $0.name) }
    let escaping = options.escapeFormulas
    func guarded(_ text: String) -> String { escaping ? escapeFormula(text) : text }
    let rows = options.rows ?? Array(0..<table.rowCount)

    var out = columns.map { quote(guarded($0.caption)) }.joined(separator: ",")
    out += newline
    let sources = columns.map { table.column(named: $0.name) }
    for row in rows {
        var first = true
        for source in sources {
            if !first { out += "," }
            first = false
            guard let source else { continue }
            out += cell(source.scalar(at: row), guarded)
        }
        out += newline
    }
    return out
}

/// The CSV as a file's bytes: UTF-8, formulas escaped unless asked not to
public func csvData(_ table: MarkTable, options: CSVOptions = .init()) -> Data {
    let text = csvText(table, options: options)
    return Data((options.bom ? "\u{FEFF}" : "").utf8) + Data(text.utf8)
}

/// What a sheet's query returned, with the captions the compiler gave its columns. The columns
/// the unpivot for Measure Values adds come last.
public func csvColumns(plan: [QueryColumn], table: MarkTable) -> [CSVColumn] {
    var out = plan.filter { table.index(of: $0.name) != nil }.map {
        CSVColumn(name: $0.name, caption: $0.caption)
    }
    let known = Set(out.map(\.name))
    let generated = [
        (measureNamesColumn, "Measure Names"), (measureValuesColumn, "Measure Values"),
    ]
    for (name, caption) in generated where table.index(of: name) != nil && !known.contains(name) {
        out.append(CSVColumn(name: name, caption: caption))
    }
    return out
}

/// The rows of the table that the scene shows: every mark's row once, in table order, without
/// the marks Hide took away. For the "visible only" option, which leaves out what the chart
/// does not draw (a filtered-out row never reaches the table, a hidden mark does).
public func visibleRows(of scene: Scene, hidden: [MarkKey] = []) -> [Int] {
    let gone = Set(hidden.map(keyID))
    var rows = Set<Int>()
    for batch in scene.marks {
        for i in 0..<batch.count {
            if !gone.isEmpty, gone.contains(keyID(batch.key[i])) { continue }
            rows.insert(Int(batch.row[i]))
        }
    }
    return rows.sorted()
}

// MARK: Values

/// RFC 4180: quote a field holding a comma, quote or line break, doubling inner quotes
private func quote(_ text: String) -> String {
    if text.isEmpty { return "\"\"" }
    // By scalar: "\r\n" is one Character in Swift
    let needsQuotes = text.unicodeScalars.contains {
        $0 == "," || $0 == "\"" || $0 == "\r" || $0 == "\n"
    }
    return needsQuotes ? "\"" + text.replacing("\"", with: "\"\"") + "\"" : text
}

private func cell(_ value: Scalar, _ guarded: (String) -> String) -> String {
    switch value {
    case .null: ""
    case .string(let text): quote(guarded(text.string))
    case .number(let number): quote(jsString(number))
    case .bool(let flag): flag ? "true" : "false"
    }
}

/// Excel, Sheets and LibreOffice run a cell that starts with one of these as a formula,
/// including the full-width forms some locales accept. A tab or line break in front is a
/// start too: it can hide one.
private let formulaStarts: Set<Unicode.Scalar> = [
    "=", "+", "-", "@", "\t", "\r", "\n", "\u{FF1D}", "\u{FF0B}", "\u{FF0D}", "\u{FF20}",
]

/// Text that is just a number ("-5", "+0.25", "1e-3") is no formula, so it is left alone:
/// `[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?`, all of it
private func isPlainNumber(_ text: String) -> Bool {
    var rest = text.utf8[...]
    func digits() -> Int {
        var count = 0
        while let c = rest.first, c >= 0x30, c <= 0x39 {
            rest.removeFirst()
            count += 1
        }
        return count
    }
    if let c = rest.first, c == UInt8(ascii: "+") || c == UInt8(ascii: "-") { rest.removeFirst() }
    let whole = digits()
    if rest.first == UInt8(ascii: ".") {
        rest.removeFirst()
        let fraction = digits()
        if whole == 0 && fraction == 0 { return false }
    } else if whole == 0 {
        return false
    }
    if let c = rest.first, c == UInt8(ascii: "e") || c == UInt8(ascii: "E") {
        rest.removeFirst()
        if let c = rest.first, c == UInt8(ascii: "+") || c == UInt8(ascii: "-") {
            rest.removeFirst()
        }
        if digits() == 0 { return false }
    }
    return rest.isEmpty
}

/// A text value a spreadsheet would run, made inert with a leading apostrophe
public func escapeFormula(_ value: String) -> String {
    guard let first = value.unicodeScalars.first, formulaStarts.contains(first),
        !isPlainNumber(value)
    else { return value }
    return "'" + value
}
