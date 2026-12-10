import DMCore
import DMSpec
import Foundation

// Value formatting and text measurement. Pure: Foundation only. A port of src/render/format.ts.

private let fullFormat = try! D3Format(",.2~f")
private let wholeFormat = try! D3Format(",.0f")
// No grouping: a year reads 2023. A fraction (a tick between years) keeps its decimals.
private let plainFormat = try! D3Format("~f")
private let percentFormat = try! D3Format(".1~%")
private let siFormat = try! D3Format(".3~s")
private let dayFormat = D3TimeFormat("%b %-d, %Y")
private let monthFormat = D3TimeFormat("%b %Y")
private let yearFormat = D3TimeFormat("%Y")

/// "12.5k" style, with B for billions rather than SI's G
public func compact(_ n: Double) -> String {
    if abs(n) < 1000 { return fullFormat(n) }
    return siFormat(n).replacingOccurrences(of: "G", with: "B")
}

/// `Date.parse` for what the data holds: ISO 8601 dates and date-times. A date alone and a
/// date-time with an offset are exact; a date-time with no offset is local time in JavaScript,
/// and here it is UTC (the app never has a time zone in the model, and the goldens run in UTC).
/// Anything else is NaN.
public func parseISOTime(_ text: String) -> Double {
    let s = Array(text.utf8)
    var i = 0
    func digits(_ count: Int) -> Int? {
        guard i + count <= s.count else { return nil }
        var value = 0
        for k in 0..<count {
            let c = s[i + k]
            guard c >= 48 && c <= 57 else { return nil }
            value = value * 10 + Int(c - 48)
        }
        i += count
        return value
    }
    func eat(_ c: Character) -> Bool {
        if i < s.count, s[i] == c.asciiValue {
            i += 1
            return true
        }
        return false
    }
    var sign = 1
    if eat("+") {
    } else if eat("-") {
        sign = -1
    }
    let yearDigits = sign == 1 && text.first != "+" && text.first != "-" ? 4 : 6
    guard let year = digits(yearDigits) else { return .nan }
    var month = 1
    var day = 1
    if eat("-") {
        guard let m = digits(2) else { return .nan }
        month = m
        if eat("-") {
            guard let d = digits(2) else { return .nan }
            day = d
        }
    }
    var hour = 0
    var minute = 0
    var second = 0
    var milli = 0
    var offsetMinutes = 0
    if i < s.count {
        guard eat("T") || eat(" ") else { return .nan }
        guard let h = digits(2), eat(":"), let m = digits(2) else { return .nan }
        hour = h
        minute = m
        if eat(":") {
            guard let sec = digits(2) else { return .nan }
            second = sec
            if eat(".") {
                var scale = 100
                var any = false
                while i < s.count, s[i] >= 48, s[i] <= 57 {
                    milli += Int(s[i] - 48) * scale
                    scale /= 10
                    i += 1
                    any = true
                }
                if !any { return .nan }
            }
        }
        if eat("Z") {
        } else if i < s.count {
            let negative = s[i] == UInt8(ascii: "-")
            guard eat("+") || eat("-") else { return .nan }
            guard let oh = digits(2) else { return .nan }
            _ = eat(":")
            guard let om = digits(2) else { return .nan }
            offsetMinutes = (oh * 60 + om) * (negative ? -1 : 1)
        }
        if i != s.count { return .nan }
    }
    guard (1...12).contains(month), (1...31).contains(day), hour <= 24, minute < 60, second < 60
    else { return .nan }
    if hour == 24 && (minute != 0 || second != 0 || milli != 0) { return .nan }
    guard CivilDate(year: sign * year, month: month, day: day) != nil else { return .nan }
    let inDay = Double(((hour * 60 + minute) * 60 + second) * 1000 + milli)
    return utcMillis(year: sign * year, month: month - 1, day: day, msOfDay: inDay)
        - Double(offsetMinutes) * 60_000
}

public func parseTime(_ value: Scalar) -> Double {
    switch value {
    case .number(let n): return n
    case .string(let text): return parseISOTime(text.string)
    default: return .nan
    }
}

/// Full-precision text for a tooltip, a label or a header
public func formatValue(_ value: Scalar, _ format: ValueFormat? = nil) -> String {
    switch value {
    case .null: return "Null"
    case .bool(let flag): return flag ? "True" : "False"
    default: break
    }
    let isTime: Bool
    switch format {
    case .date, .month, .year, .time: isTime = true
    default: isTime = false
    }
    if isTime {
        let t = parseTime(value)
        if t.isNaN { return stringValue(value) }
        switch format {
        case .date: return dayFormat(t)
        case .month: return monthFormat(t)
        case .year: return yearFormat(t)
        case .time(let specifier): return D3TimeFormat(specifier)(t)
        default: break
        }
    }
    guard case .number(let n) = value else { return stringValue(value) }
    if !n.isFinite { return jsString(n) }
    switch format {
    case nil, .number: return fullFormat(n)
    case .integer: return plainFormat(n)
    case .compact: return compact(n)
    case .currency: return (n < 0 ? "-$" : "$") + wholeFormat(abs(n))
    case .percent: return percentFormat(n)
    case .d3(let specifier):
        return (try? D3Format(specifier))?(n) ?? jsString(n)
    default: return jsString(n)
    }
}

private func stringValue(_ value: Scalar) -> String {
    switch value {
    case .string(let text): return text.string
    case .number(let n): return jsString(n)
    case .bool(let flag): return flag ? "true" : "false"
    case .null: return "null"
    }
}

/// How the ticks of one axis are written
public struct TickFormat: Sendable {
    private enum Style: Sendable {
        case percent, plain, full, si
        case d3(D3Format)
    }

    private let style: Style
    private let currency: Bool

    public func callAsFunction(_ n: Double) -> String {
        let body = text(currency ? abs(n) : n)
        return currency ? (n < 0 ? "-$" : "$") + body : body
    }

    private func text(_ n: Double) -> String {
        switch style {
        case .percent: return percentFormat(n)
        case .plain: return plainFormat(n)
        case .full: return fullFormat(n)
        case .si: return siFormat(n).replacingOccurrences(of: "G", with: "B")
        case .d3(let f): return f(n)
        }
    }

    /// Compact once the axis reaches 10,000 (dataviz rule), in full below it. One style per
    /// axis, so the decision takes the axis maximum.
    public init(maxAbs: Double, format: ValueFormat?) {
        switch format {
        case .percent?:
            style = .percent
            currency = false
        case .integer?:
            style = .plain
            currency = false
        case .d3(let specifier)?:
            if let f = try? D3Format(specifier) {
                style = .d3(f)
            } else {
                style = maxAbs >= 10_000 ? .si : .full
            }
            currency = false
        case .currency?:
            style = maxAbs >= 10_000 ? .si : .full
            currency = true
        default:
            style = maxAbs >= 10_000 ? .si : .full
            currency = false
        }
    }
}

public func cssFont(_ font: FontSpec, sans: String, mono: String) -> String {
    "\(font.weight) \(jsString(font.size))px \(font.family == .mono ? mono : sans)"
}

// Advance widths for IBM Plex Sans in em, by character class. Close enough to lay out headers
// and gutters when no font is around (unit tests, goldens); the app passes real metrics
// through `measureText`.
private let narrow: Set<Unicode.Scalar> = Set("iljI.,:;'!|()[]{} ftr".unicodeScalars)
private let wide: Set<Unicode.Scalar> = Set("mwMW@%".unicodeScalars)

public func approxMeasure(_ text: String, _ font: String) -> Double {
    var size = 12.0
    if let end = font.range(of: "px") {
        var start = end.lowerBound
        while start > font.startIndex {
            let before = font[font.index(before: start)]
            guard before.isASCII, before.isNumber || before == "." else { break }
            start = font.index(before: start)
        }
        size = Double(font[start..<end.lowerBound]) ?? 12
    }
    let mono = font.contains("Mono")
    var em = 0.0
    for ch in text.unicodeScalars {
        if mono {
            em += 0.6
        } else if ch.value >= 48 && ch.value <= 57 {
            em += 0.6
        } else if narrow.contains(ch) {
            em += 0.3
        } else if wide.contains(ch) {
            em += 0.85
        } else if ch.value >= 65 && ch.value <= 90 {
            em += 0.65
        } else {
            em += 0.53
        }
    }
    return em * size
}

/// Shortens `text` with an ellipsis until it fits `maxWidth`
public func fitText(_ text: String, maxWidth: Double, font: String, measure: MeasureText) -> String
{
    if measure(text, font) <= maxWidth { return text }
    if maxWidth <= measure("…", font) { return "" }
    let units = Array(text.utf16)
    var lo = 0
    var hi = units.count
    while lo < hi {
        let mid = (lo + hi + 1) / 2
        if measure(String(decoding: units[..<mid], as: UTF16.self) + "…", font) <= maxWidth {
            lo = mid
        } else {
            hi = mid - 1
        }
    }
    if lo == 0 { return "" }
    var head = String(decoding: units[..<lo], as: UTF16.self)
    while let last = head.unicodeScalars.last, last.properties.isWhitespace || last.value == 0xFEFF
    {
        head.unicodeScalars.removeLast()
    }
    return head + "…"
}
