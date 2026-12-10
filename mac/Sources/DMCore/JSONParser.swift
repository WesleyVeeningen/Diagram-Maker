/// Why a text is not JSON.
public struct JSONParseError: Error, Hashable, Sendable, CustomStringConvertible {
    public var message: String
    /// Byte offset in the UTF-8 text where parsing stopped
    public var offset: Int

    public var description: String { message }
}

/// `JSON.parse` for text, with the same grammar: no trailing commas, no comments, no `NaN`, no
/// leading zeros, only space, tab, newline and carriage return as whitespace, raw control
/// characters not allowed inside strings. A duplicate key keeps the last value.
///
/// Nesting is capped at `maximumDepth`. That is far deeper than any workbook, and it means a
/// corrupt file made of ten thousand `[` is an error here instead of a stack overflow.
public enum JSONParser {
    public static let maximumDepth = 200

    public static func parse(_ text: String) throws(JSONParseError) -> JSONValue {
        var parser = Parser(bytes: Array(text.utf8))
        return try parser.parseDocument()
    }

    private struct Parser {
        let bytes: [UInt8]
        var position = 0

        init(bytes: [UInt8]) {
            self.bytes = bytes
        }

        mutating func parseDocument() throws(JSONParseError) -> JSONValue {
            skipWhitespace()
            let value = try parseValue(depth: 0)
            skipWhitespace()
            if position < bytes.count { throw unexpected() }
            return value
        }

        func fail(_ message: String) -> JSONParseError {
            JSONParseError(message: message, offset: position)
        }

        /// "Unexpected end of JSON input", or a message naming the token
        func unexpected() -> JSONParseError {
            guard position < bytes.count else { return fail("Unexpected end of JSON input") }
            let byte = bytes[position]
            let shown =
                byte >= 0x20 && byte < 0x7F
                ? String(UnicodeScalar(byte)) : "byte 0x\(String(byte, radix: 16))"
            return fail("Unexpected token '\(shown)' at position \(position)")
        }

        mutating func skipWhitespace() {
            while position < bytes.count {
                switch bytes[position] {
                case 0x20, 0x09, 0x0A, 0x0D: position += 1
                default: return
                }
            }
        }

        mutating func parseValue(depth: Int) throws(JSONParseError) -> JSONValue {
            guard position < bytes.count else { throw unexpected() }
            switch bytes[position] {
            case UInt8(ascii: "{"): return try parseObject(depth: depth + 1)
            case UInt8(ascii: "["): return try parseArray(depth: depth + 1)
            case UInt8(ascii: "\""): return .string(try parseString())
            case UInt8(ascii: "t"):
                try expect("true")
                return .bool(true)
            case UInt8(ascii: "f"):
                try expect("false")
                return .bool(false)
            case UInt8(ascii: "n"):
                try expect("null")
                return .null
            case UInt8(ascii: "-"), UInt8(ascii: "0")...UInt8(ascii: "9"):
                return .number(try parseNumber())
            default: throw unexpected()
            }
        }

        mutating func expect(_ word: StaticString) throws(JSONParseError) {
            for expected in word.withUTF8Buffer({ Array($0) }) {
                guard position < bytes.count, bytes[position] == expected else {
                    throw unexpected()
                }
                position += 1
            }
        }

        mutating func parseArray(depth: Int) throws(JSONParseError) -> JSONValue {
            if depth > JSONParser.maximumDepth { throw fail("Nesting is too deep") }
            position += 1  // [
            var items: [JSONValue] = []
            skipWhitespace()
            if position < bytes.count, bytes[position] == UInt8(ascii: "]") {
                position += 1
                return .array(items)
            }
            while true {
                skipWhitespace()
                items.append(try parseValue(depth: depth))
                skipWhitespace()
                guard position < bytes.count else { throw unexpected() }
                if bytes[position] == UInt8(ascii: ",") {
                    position += 1
                } else if bytes[position] == UInt8(ascii: "]") {
                    position += 1
                    return .array(items)
                } else {
                    throw unexpected()
                }
            }
        }

        mutating func parseObject(depth: Int) throws(JSONParseError) -> JSONValue {
            if depth > JSONParser.maximumDepth { throw fail("Nesting is too deep") }
            position += 1  // {
            var record = OrderedRecord<JSONValue>()
            skipWhitespace()
            if position < bytes.count, bytes[position] == UInt8(ascii: "}") {
                position += 1
                return .object(record)
            }
            while true {
                skipWhitespace()
                guard position < bytes.count, bytes[position] == UInt8(ascii: "\"") else {
                    throw unexpected()
                }
                let key = try parseString()
                skipWhitespace()
                guard position < bytes.count, bytes[position] == UInt8(ascii: ":") else {
                    throw unexpected()
                }
                position += 1
                skipWhitespace()
                record[key] = try parseValue(depth: depth)
                skipWhitespace()
                guard position < bytes.count else { throw unexpected() }
                if bytes[position] == UInt8(ascii: ",") {
                    position += 1
                } else if bytes[position] == UInt8(ascii: "}") {
                    position += 1
                    return .object(record)
                } else {
                    throw unexpected()
                }
            }
        }

        mutating func parseNumber() throws(JSONParseError) -> Double {
            let start = position
            if bytes[position] == UInt8(ascii: "-") { position += 1 }
            guard position < bytes.count else { throw unexpected() }
            if bytes[position] == UInt8(ascii: "0") {
                position += 1
            } else if (UInt8(ascii: "1")...UInt8(ascii: "9")).contains(bytes[position]) {
                skipDigits()
            } else {
                throw unexpected()
            }
            if position < bytes.count, bytes[position] == UInt8(ascii: ".") {
                position += 1
                guard position < bytes.count, isDigit(bytes[position]) else { throw unexpected() }
                skipDigits()
            }
            if position < bytes.count,
                bytes[position] == UInt8(ascii: "e") || bytes[position] == UInt8(ascii: "E")
            {
                position += 1
                if position < bytes.count,
                    bytes[position] == UInt8(ascii: "+") || bytes[position] == UInt8(ascii: "-")
                {
                    position += 1
                }
                guard position < bytes.count, isDigit(bytes[position]) else { throw unexpected() }
                skipDigits()
            }
            // Correctly rounded, like V8's own conversion. Too large a number is infinity, as it is in JS.
            let text = String(decoding: bytes[start..<position], as: UTF8.self)
            guard let value = Double(text) else { throw fail("Bad number \(text)") }
            return value
        }

        func isDigit(_ byte: UInt8) -> Bool {
            (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
        }

        mutating func skipDigits() {
            while position < bytes.count, isDigit(bytes[position]) { position += 1 }
        }

        mutating func parseString() throws(JSONParseError) -> JSString {
            position += 1  // opening quote
            var units: [UInt16] = []
            while true {
                guard position < bytes.count else { throw unexpected() }
                let byte = bytes[position]
                switch byte {
                case UInt8(ascii: "\""):
                    position += 1
                    return JSString(units: units)
                case UInt8(ascii: "\\"):
                    position += 1
                    try parseEscape(into: &units)
                case 0x00..<0x20:
                    throw fail("Bad control character in string literal at position \(position)")
                case 0x20..<0x80:
                    units.append(UInt16(byte))
                    position += 1
                default:
                    try parseMultibyte(into: &units)
                }
            }
        }

        mutating func parseEscape(into units: inout [UInt16]) throws(JSONParseError) {
            guard position < bytes.count else { throw unexpected() }
            let escape = bytes[position]
            position += 1
            switch escape {
            case UInt8(ascii: "\""): units.append(0x22)
            case UInt8(ascii: "\\"): units.append(0x5C)
            case UInt8(ascii: "/"): units.append(0x2F)
            case UInt8(ascii: "b"): units.append(0x08)
            case UInt8(ascii: "f"): units.append(0x0C)
            case UInt8(ascii: "n"): units.append(0x0A)
            case UInt8(ascii: "r"): units.append(0x0D)
            case UInt8(ascii: "t"): units.append(0x09)
            case UInt8(ascii: "u"):
                // Four hex digits, kept as they are: a lone surrogate stays a lone surrogate
                var unit: UInt16 = 0
                for _ in 0..<4 {
                    guard position < bytes.count, let digit = hexValue(bytes[position]) else {
                        throw unexpected()
                    }
                    unit = unit << 4 | UInt16(digit)
                    position += 1
                }
                units.append(unit)
            default:
                position -= 1
                throw unexpected()
            }
        }

        func hexValue(_ byte: UInt8) -> UInt8? {
            switch byte {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): byte - UInt8(ascii: "0")
            case UInt8(ascii: "a")...UInt8(ascii: "f"): byte - UInt8(ascii: "a") + 10
            case UInt8(ascii: "A")...UInt8(ascii: "F"): byte - UInt8(ascii: "A") + 10
            default: nil
            }
        }

        /// One UTF-8 sequence (the text came from a `String`, so it is well formed) as UTF-16
        mutating func parseMultibyte(into units: inout [UInt16]) throws(JSONParseError) {
            let lead = bytes[position]
            let length: Int
            var scalar: UInt32
            switch lead {
            case 0xC0..<0xE0:
                length = 2
                scalar = UInt32(lead & 0x1F)
            case 0xE0..<0xF0:
                length = 3
                scalar = UInt32(lead & 0x0F)
            case 0xF0..<0xF8:
                length = 4
                scalar = UInt32(lead & 0x07)
            default: throw fail("Invalid UTF-8 at position \(position)")
            }
            guard position + length <= bytes.count else { throw unexpected() }
            for offset in 1..<length {
                let next = bytes[position + offset]
                guard next & 0xC0 == 0x80 else {
                    throw fail("Invalid UTF-8 at position \(position)")
                }
                scalar = scalar << 6 | UInt32(next & 0x3F)
            }
            position += length
            guard let value = Unicode.Scalar(scalar) else {
                throw fail("Invalid UTF-8 at position \(position)")
            }
            units.append(contentsOf: UTF16.encode(value)!)
        }
    }
}
