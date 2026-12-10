/// `JSON.stringify(sortKeys(value), null, 2) + '\n'`, written the way V8 writes it. This is the
/// `.dmw` text, and it is not what `JSONEncoder` produces: that one pads empty arrays, puts a
/// space before every colon, escapes `/`, writes `5.0`, and sorts keys another way. The save
/// path never goes through it.
///
/// - two spaces per level, `[]` and `{}` for empty values, a newline at the end
/// - keys of every object in the order V8 enumerates the sorted object: index-like keys (`"0"`,
///   `"2"`, `"10"`) first in numeric order, then the rest by UTF-16 code unit
/// - numbers through `jsString`, so `-0` is `0` and `1E21` is `1e+21`
/// - strings escaped like `JSON.stringify`: `"`, `\`, control characters and lone
///   surrogates, nothing else (`/`, `é` and U+2028 stay as they are)
public enum CanonicalJSON {
    public static func write(_ value: JSONValue) -> String {
        var out: [UInt8] = []
        out.reserveCapacity(4096)
        append(value, indent: 0, to: &out)
        out.append(0x0A)
        return String(decoding: out, as: UTF8.self)
    }

    /// The keys of a record in canonical order
    public static func orderedKeys(of keys: [JSString]) -> [JSString] {
        var indexLike: [(key: JSString, number: UInt32)] = []
        var other: [JSString] = []
        for key in keys {
            if let number = arrayIndex(key) {
                indexLike.append((key, number))
            } else {
                other.append(key)
            }
        }
        indexLike.sort { $0.number < $1.number }
        other.sort(by: utf16Less)
        return indexLike.map(\.key) + other
    }

    /// V8 keeps these keys apart, as elements: canonical decimal spelling of an integer from 0
    /// to 2³²−2 (`"01"`, `"-1"` and `"4294967295"` are ordinary keys).
    public static func arrayIndex(_ key: JSString) -> UInt32? {
        let units = key.units
        guard !units.isEmpty, units.count <= 10 else { return nil }
        if units[0] == 0x30 { return units.count == 1 ? 0 : nil }
        var number: UInt64 = 0
        for unit in units {
            guard unit >= 0x30, unit <= 0x39 else { return nil }
            number = number * 10 + UInt64(unit - 0x30)
        }
        return number <= 4_294_967_294 ? UInt32(number) : nil
    }

    private static func append(_ value: JSONValue, indent: Int, to out: inout [UInt8]) {
        switch value {
        case .null:
            out.append(contentsOf: "null".utf8)
        case .bool(let flag):
            out.append(contentsOf: (flag ? "true" : "false").utf8)
        case .number(let number):
            // JSON.stringify writes null for what JSON can't hold. A valid workbook has none.
            out.append(contentsOf: (number.isFinite ? jsString(number) : "null").utf8)
        case .string(let text):
            appendString(text, to: &out)
        case .array(let items):
            if items.isEmpty {
                out.append(contentsOf: "[]".utf8)
                return
            }
            out.append(UInt8(ascii: "["))
            for (index, item) in items.enumerated() {
                if index > 0 { out.append(UInt8(ascii: ",")) }
                newline(indent + 1, to: &out)
                append(item, indent: indent + 1, to: &out)
            }
            newline(indent, to: &out)
            out.append(UInt8(ascii: "]"))
        case .object(let record):
            if record.isEmpty {
                out.append(contentsOf: "{}".utf8)
                return
            }
            out.append(UInt8(ascii: "{"))
            for (index, key) in orderedKeys(of: record.keys).enumerated() {
                if index > 0 { out.append(UInt8(ascii: ",")) }
                newline(indent + 1, to: &out)
                appendString(key, to: &out)
                out.append(contentsOf: ": ".utf8)
                append(record[key]!, indent: indent + 1, to: &out)
            }
            newline(indent, to: &out)
            out.append(UInt8(ascii: "}"))
        }
    }

    private static func newline(_ indent: Int, to out: inout [UInt8]) {
        out.append(0x0A)
        out.append(contentsOf: repeatElement(UInt8(ascii: " "), count: indent * 2))
    }

    private static let hex = Array("0123456789abcdef".utf8)

    private static func appendEscape(_ unit: UInt16, to out: inout [UInt8]) {
        out.append(contentsOf: "\\u".utf8)
        for shift in stride(from: 12, through: 0, by: -4) {
            out.append(hex[Int(unit >> UInt16(shift)) & 0xF])
        }
    }

    private static func appendString(_ text: JSString, to out: inout [UInt8]) {
        out.append(UInt8(ascii: "\""))
        let units = text.units
        var index = 0
        while index < units.count {
            let unit = units[index]
            index += 1
            switch unit {
            case 0x22: out.append(contentsOf: "\\\"".utf8)
            case 0x5C: out.append(contentsOf: "\\\\".utf8)
            case 0x08: out.append(contentsOf: "\\b".utf8)
            case 0x0C: out.append(contentsOf: "\\f".utf8)
            case 0x0A: out.append(contentsOf: "\\n".utf8)
            case 0x0D: out.append(contentsOf: "\\r".utf8)
            case 0x09: out.append(contentsOf: "\\t".utf8)
            case 0x00..<0x20: appendEscape(unit, to: &out)
            case 0x20..<0x80: out.append(UInt8(unit))
            case 0xD800...0xDBFF:
                if index < units.count, UTF16.isTrailSurrogate(units[index]) {
                    let pair = [unit, units[index]]
                    index += 1
                    out.append(contentsOf: String(decoding: pair, as: UTF16.self).utf8)
                } else {
                    appendEscape(unit, to: &out)
                }
            case 0xDC00...0xDFFF: appendEscape(unit, to: &out)
            default:
                out.append(contentsOf: String(decoding: [unit], as: UTF16.self).utf8)
            }
        }
        out.append(UInt8(ascii: "\""))
    }
}
