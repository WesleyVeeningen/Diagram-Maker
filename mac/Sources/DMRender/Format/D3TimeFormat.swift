import DMCore
import Foundation

/// `d3.utcFormat(specifier)` with the default en-US locale: a compiled specifier that writes a
/// UTC instant (milliseconds since the epoch). Directives follow d3-time-format 4.1, including
/// what it writes for an Invalid Date (`NaN` fields and empty names).
public struct D3TimeFormat: Sendable {
    private let specifier: [Character]

    public init(_ specifier: String) {
        self.specifier = Array(specifier)
    }

    private static let shortDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let days = [
        "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]
    private static let shortMonths = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    private static let months = [
        "January", "February", "March", "April", "May", "June", "July", "August", "September",
        "October", "November", "December",
    ]

    public func callAsFunction(_ ms: Double) -> String {
        format(ms)
    }

    public func format(_ ms: Double) -> String {
        Self.write(specifier, ms: ms, fields: UTCFields(ms: ms))
    }

    private static func write(_ spec: [Character], ms: Double, fields f: UTCFields?) -> String {
        var out = ""
        var i = 0
        while i < spec.count {
            let c = spec[i]
            i += 1
            guard c == "%" else {
                out.append(c)
                continue
            }
            // `%` then an optional pad flag, then the directive; a trailing `%` writes nothing
            var directive: Character? = i < spec.count ? spec[i] : nil
            i += 1
            var fill: String? = nil
            if let d = directive, let flag = pads[d] {
                fill = flag
                directive = i < spec.count ? spec[i] : nil
                i += 1
            }
            guard let d = directive else { break }
            let pad = fill ?? (d == "e" ? " " : "0")
            if let text = directiveText(d, pad: pad, ms: ms, fields: f) {
                out += text
            } else {
                out.append(d)
            }
        }
        return out
    }

    private static let pads: [Character: String] = ["-": "", "_": " ", "0": "0"]

    /// d3's `pad(value, fill, width)`; NaN prints as "NaN"
    private static func padded(_ value: Int?, _ fill: String, _ width: Int) -> String {
        guard let value else { return pad("NaN", fill, width) }
        let sign = value < 0 ? "-" : ""
        return sign + pad(String(abs(value)), fill, width)
    }

    private static func pad(_ text: String, _ fill: String, _ width: Int) -> String {
        text.count < width ? String(repeating: fill, count: width - text.count) + text : text
    }

    private static func directiveText(
        _ d: Character, pad p: String, ms: Double, fields f: UTCFields?
    ) -> String? {
        switch d {
        case "a": return f.map { shortDays[$0.weekday] } ?? ""
        case "A": return f.map { days[$0.weekday] } ?? ""
        case "b": return f.map { shortMonths[$0.month] } ?? ""
        case "B": return f.map { months[$0.month] } ?? ""
        case "c": return write(Array("%x, %X"), ms: ms, fields: f)
        case "d", "e": return padded(f?.day, p, 2)
        case "f": return padded(f?.milli, p, 3) + "000"
        case "g": return padded(f.flatMap { isoYear($0, ms) }.map { $0 % 100 }, p, 2)
        case "G": return padded(f.flatMap { isoYear($0, ms) }.map { $0 % 10000 }, p, 4)
        case "H": return padded(f?.hour, p, 2)
        case "I": return padded(f.map { $0.hour % 12 == 0 ? 12 : $0.hour % 12 } ?? 12, p, 2)
        case "j":
            guard f != nil else { return padded(nil, p, 3) }
            let start = TimeInterval.year.floor(ms)
            return padded(1 + Int(TimeInterval.day.count(start, ms)), p, 3)
        case "L": return padded(f?.milli, p, 3)
        case "m": return padded(f.map { $0.month + 1 }, p, 2)
        case "M": return padded(f?.minute, p, 2)
        case "p": return (f?.hour ?? 0) >= 12 ? "PM" : "AM"
        case "q": return String(1 + (f?.month ?? 0) / 3)
        case "Q": return f == nil ? "NaN" : jsString(ms)
        case "s": return f == nil ? "NaN" : jsString((ms / 1000).rounded(.down))
        case "S": return padded(f?.second, p, 2)
        case "u": return f.map { String($0.weekday == 0 ? 7 : $0.weekday) } ?? "NaN"
        case "U":
            guard f != nil else { return padded(nil, p, 2) }
            let start = TimeInterval.year.floor(ms) - 1
            return padded(Int(TimeInterval.sunday.count(start, ms)), p, 2)
        case "V":
            guard let f else { return padded(nil, p, 2) }
            let thursday = isoThursday(f, ms)
            let yearStart = TimeInterval.year.floor(thursday)
            let jan1 = UTCFields(ms: yearStart)?.weekday == 4 ? 1 : 0
            return padded(Int(TimeInterval.thursday.count(yearStart, thursday)) + jan1, p, 2)
        case "w": return f.map { String($0.weekday) } ?? "NaN"
        case "W":
            guard f != nil else { return padded(nil, p, 2) }
            let start = TimeInterval.year.floor(ms) - 1
            return padded(Int(TimeInterval.monday.count(start, ms)), p, 2)
        case "x": return write(Array("%-m/%-d/%Y"), ms: ms, fields: f)
        case "X": return write(Array("%-I:%M:%S %p"), ms: ms, fields: f)
        case "y": return padded(f.map { $0.year % 100 }, p, 2)
        case "Y": return padded(f.map { $0.year % 10000 }, p, 4)
        case "Z": return "+0000"
        case "%": return "%"
        default: return nil
        }
    }

    /// The Thursday of the ISO week a date belongs to (d3's `UTCdISO`)
    private static func isoThursday(_ f: UTCFields, _ ms: Double) -> Double {
        f.weekday >= 4 || f.weekday == 0
            ? TimeInterval.thursday.floor(ms) : TimeInterval.thursday.ceil(ms)
    }

    private static func isoYear(_ f: UTCFields, _ ms: Double) -> Int? {
        UTCFields(ms: isoThursday(f, ms))?.year
    }
}
