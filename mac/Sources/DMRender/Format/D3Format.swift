import DMCore
import Foundation

/// A d3-format specifier: `[[fill]align][sign][symbol][0][width][,][.precision][~][type]`.
///
/// A line-by-line port of d3-format 3.1 with its default en-US locale (a comma for thousands,
/// `$` in front, U+2212 for minus), which is all the web renderer ever uses.
public struct FormatSpecifier: Hashable, Sendable {
    public var fill = " "
    public var align = ">"
    public var sign = "-"
    public var symbol = ""
    public var zero = false
    public var width: Int?
    public var comma = false
    public var precision: Int?
    public var trim = false
    public var type = ""

    public struct Invalid: Error, Hashable, Sendable {
        public var specifier: String
    }

    public init(_ specifier: String) throws {
        // The regular expression d3 uses, read by hand (a Swift `Regex` is not Sendable, so it
        // cannot live in a static):
        //   ^(?:(.)?([<>=^]))?([+\-( ])?([$#])?(0)?(\d+)?(,)?(\.\d+)?(~)?([a-z%])?$
        let chars = Array(specifier)
        var i = 0
        func peek(_ offset: Int = 0) -> Character? {
            i + offset < chars.count ? chars[i + offset] : nil
        }
        func isDigit(_ c: Character?) -> Bool { c.map { $0 >= "0" && $0 <= "9" } ?? false }
        let aligns: Set<Character> = ["<", ">", "=", "^"]
        if let second = peek(1), aligns.contains(second) {
            fill = String(chars[i])
            align = String(second)
            i += 2
        } else if let first = peek(), aligns.contains(first) {
            align = String(first)
            i += 1
        }
        if let c = peek(), "+-( ".contains(c) {
            sign = String(c)
            i += 1
        }
        if let c = peek(), c == "$" || c == "#" {
            symbol = String(c)
            i += 1
        }
        if peek() == "0" {
            zero = true
            i += 1
        }
        var digits = ""
        while isDigit(peek()) {
            digits.append(chars[i])
            i += 1
        }
        if !digits.isEmpty { width = Int(digits) }
        if peek() == "," {
            comma = true
            i += 1
        }
        if peek() == "." {
            i += 1
            var places = ""
            while isDigit(peek()) {
                places.append(chars[i])
                i += 1
            }
            if places.isEmpty { throw Invalid(specifier: specifier) }
            precision = Int(places)
        }
        if peek() == "~" {
            trim = true
            i += 1
        }
        if let c = peek(), c == "%" || (c.isASCII && c.isLetter) {
            type = String(c)
            i += 1
        }
        if i != chars.count { throw Invalid(specifier: specifier) }
    }
}

/// A compiled format: `D3Format(",.2f")(1234.5)` is `"1,234.50"`.
public struct D3Format: Sendable {
    private let spec: FormatSpecifier
    private let prefix: String
    private let suffix: String
    private let type: String
    private let precision: Int
    private let comma: Bool
    private let zero: Bool
    private let fill: String
    private let align: String
    private let trim: Bool
    private let maybeSuffix: Bool

    private static let prefixes = [
        "y", "z", "a", "f", "p", "n", "µ", "m", "", "k", "M", "G", "T", "P", "E", "Z", "Y",
    ]
    private static let minus = "\u{2212}"
    private static let knownTypes: Set<String> = [
        "%", "b", "c", "d", "e", "f", "g", "o", "p", "r", "s", "X", "x",
    ]

    public init(_ specifier: String, extraSuffix: String = "") throws {
        try self.init(spec: FormatSpecifier(specifier), extraSuffix: extraSuffix)
    }

    public init(spec specifier: FormatSpecifier, extraSuffix: String = "") {
        var type = specifier.type
        var precision = specifier.precision
        var trim = specifier.trim
        var comma = specifier.comma
        var zero = specifier.zero
        var fill = specifier.fill
        var align = specifier.align

        // The "n" type is an alias for ",g".
        if type == "n" {
            comma = true
            type = "g"
        } else if !Self.knownTypes.contains(type) {
            // The "" type, and any invalid type, is an alias for ".12~g".
            if precision == nil { precision = 12 }
            trim = true
            type = "g"
        }
        // If zero fill is specified, padding goes after sign and before digits.
        if zero || (fill == "0" && align == "=") {
            zero = true
            fill = "0"
            align = "="
        }
        let symbol = specifier.symbol
        let currencyPrefix = symbol == "$" ? "$" : ""
        let radixPrefix = symbol == "#" && "boxX".contains(type) ? "0" + type.lowercased() : ""
        prefix = currencyPrefix + radixPrefix
        suffix = (type == "%" || type == "p" ? "%" : "") + extraSuffix
        maybeSuffix = "defgprs%".contains(type)
        let clampSignificant = "gprs".contains(type)
        self.precision =
            precision.map { clampSignificant ? max(1, min(21, $0)) : max(0, min(20, $0)) } ?? 6
        self.type = type
        self.comma = comma
        self.zero = zero
        self.fill = fill
        self.align = align
        self.trim = trim
        self.spec = specifier
    }

    public func callAsFunction(_ input: Double) -> String {
        format(input)
    }

    public func format(_ input: Double) -> String {
        var valuePrefix = prefix
        var valueSuffix = suffix
        var value: String

        if type == "c" {
            valueSuffix = jsString(input) + valueSuffix
            value = ""
        } else {
            let negativeInput = input < 0 || (input == 0 && input.sign == .minus)
            var negative = negativeInput
            var prefixExponent: Int?
            if input.isNaN {
                value = "NaN"
            } else {
                (value, prefixExponent) = Self.formatType(type, abs(input), precision)
            }
            if trim { value = Self.trimZeros(value) }
            // A negative value that rounds to zero loses its sign, unless "+" asks for it.
            if negative, Self.numeric(value) == 0, spec.sign != "+" { negative = false }

            let sign = spec.sign
            valuePrefix =
                (negative
                    ? (sign == "(" ? sign : Self.minus) : (sign == "-" || sign == "(" ? "" : sign))
                + valuePrefix
            let siPrefix =
                type == "s" && !input.isNaN && prefixExponent != nil
                ? Self.prefixes[8 + prefixExponent! / 3] : ""
            valueSuffix = siPrefix + valueSuffix + (negative && sign == "(" ? ")" : "")

            // Break the value into the integer part that can be grouped and the fraction or
            // exponent that can't.
            if maybeSuffix {
                let units = Array(value.utf16)
                for (index, unit) in units.enumerated() where unit < 48 || unit > 57 {
                    let head = String(decoding: units[..<index], as: UTF16.self)
                    let tail =
                        unit == 46
                        ? "." + String(decoding: units[(index + 1)...], as: UTF16.self)
                        : String(decoding: units[index...], as: UTF16.self)
                    valueSuffix = tail + valueSuffix
                    value = head
                    break
                }
            }
        }

        // If the fill character is not "0", grouping is applied before padding.
        if comma && !zero { value = Self.group(value, width: Int.max) }

        let length = valuePrefix.utf16.count + value.utf16.count + valueSuffix.utf16.count
        var padding =
            spec.width.map { length < $0 ? String(repeating: fill, count: $0 - length) : "" } ?? ""

        // If the fill character is "0", grouping is applied after padding.
        if comma && zero {
            let width = spec.width ?? Int.max
            value = Self.group(
                padding + value, width: padding.isEmpty ? Int.max : width - valueSuffix.utf16.count)
            padding = ""
        }

        switch align {
        case "<": return valuePrefix + value + valueSuffix + padding
        case "=": return valuePrefix + padding + value + valueSuffix
        case "^":
            let half = padding.count >> 1
            return String(padding.prefix(half)) + valuePrefix + value + valueSuffix
                + String(padding.dropFirst(half))
        default: return padding + valuePrefix + value + valueSuffix
        }
    }

    // MARK: Number types

    private static func formatType(_ type: String, _ x: Double, _ p: Int) -> (String, Int?) {
        switch type {
        case "%": return (toFixed(x * 100, p), nil)
        case "b": return (radixText(x, 2), nil)
        case "c": return (jsString(x), nil)
        case "d": return (formatDecimal(x), nil)
        case "e": return (x.isFinite ? JSNumberText.toExponential(x, p) : jsString(x), nil)
        case "f": return (toFixed(x, p), nil)
        case "g": return (x.isFinite ? JSNumberText.toPrecision(x, p) : jsString(x), nil)
        case "o": return (radixText(x, 8), nil)
        case "p": return (formatRounded(x * 100, p), nil)
        case "r": return (formatRounded(x, p), nil)
        case "s": return formatPrefixAuto(x, p)
        case "X": return (radixText(x, 16).uppercased(), nil)
        default: return (radixText(x, 16), nil)  // "x"
        }
    }

    /// `Math.round(x).toString(radix)`, exact for the whole range of a double
    private static func radixText(_ x: Double, _ base: Int) -> String {
        let rounded = jsRound(x)
        if !rounded.isFinite { return jsString(rounded) }
        if abs(rounded) < 9.0e18 { return String(Int(rounded), radix: base) }
        // A large double is an integer: take its exact decimal digits and divide down.
        var digits = Array(String(format: "%.0f", abs(rounded)).utf8).map { Int($0) - 48 }
        var out: [Character] = []
        while !digits.isEmpty {
            var remainder = 0
            var next: [Int] = []
            for d in digits {
                let value = remainder * 10 + d
                let q = value / base
                remainder = value % base
                if !next.isEmpty || q > 0 { next.append(q) }
            }
            out.append(Character(String(remainder, radix: base)))
            digits = next
        }
        return (rounded < 0 ? "-" : "") + String(out.reversed())
    }

    private static func toFixed(_ x: Double, _ p: Int) -> String {
        x.isFinite ? JSNumberText.toFixed(x, p) : jsString(x)
    }

    private static func formatDecimal(_ x: Double) -> String {
        let rounded = jsRound(x)
        if !rounded.isFinite { return jsString(rounded) }
        return abs(rounded) >= 1e21 ? String(format: "%.0f", rounded) : jsString(rounded)
    }

    /// Digits and exponent of `x` (positive, finite) at `p` significant digits, or nil for 0,
    /// NaN and infinities.
    static func decimalParts(_ x: Double, _ p: Int?) -> (coefficient: String, exponent: Int)? {
        if !x.isFinite || x == 0 { return nil }
        let (digits, exponent) = JSNumberText.exponentialParts(x, precision: p)
        return (String(decoding: digits, as: UTF8.self), exponent)
    }

    private static func formatPrefixAuto(_ x: Double, _ p: Int) -> (String, Int?) {
        guard let d = decimalParts(x, p) else {
            return (x.isFinite ? JSNumberText.toPrecision(x, p) : jsString(x), nil)
        }
        let prefixExponent = max(-8, min(8, Int((Double(d.exponent) / 3).rounded(.down)))) * 3
        let i = d.exponent - prefixExponent + 1
        let n = d.coefficient.count
        let text: String
        if i == n {
            text = d.coefficient
        } else if i > n {
            text = d.coefficient + String(repeating: "0", count: i - n)
        } else if i > 0 {
            text = String(d.coefficient.prefix(i)) + "." + d.coefficient.dropFirst(i)
        } else {
            // Less than 1y
            let rest = decimalParts(x, max(0, p + i - 1))?.coefficient ?? ""
            text = "0." + String(repeating: "0", count: -i) + rest
        }
        return (text, prefixExponent)
    }

    private static func formatRounded(_ x: Double, _ p: Int) -> String {
        guard let d = decimalParts(x, p) else { return jsString(x) }
        if d.exponent < 0 {
            return "0." + String(repeating: "0", count: -d.exponent - 1) + d.coefficient
        }
        if d.coefficient.count > d.exponent + 1 {
            return String(d.coefficient.prefix(d.exponent + 1)) + "."
                + d.coefficient.dropFirst(d.exponent + 1)
        }
        return d.coefficient + String(repeating: "0", count: d.exponent - d.coefficient.count + 1)
    }

    /// Trims insignificant zeros, e.g. 1.2000k becomes 1.2k.
    private static func trimZeros(_ s: String) -> String {
        let units = Array(s.utf16)
        let n = units.count
        var i0 = -1
        var i1 = 0
        var i = 1
        scan: while i < n {
            switch units[i] {
            case 46:
                i0 = i
                i1 = i
            case 48:
                if i0 == 0 { i0 = i }
                i1 = i
            default:
                // `if (!+s[i]) break out`: a non-digit (or a zero) ends the scan
                let digit = units[i] >= 49 && units[i] <= 57
                if !digit { break scan }
                if i0 > 0 { i0 = 0 }
            }
            i += 1
        }
        guard i0 > 0 else { return s }
        return String(decoding: units[..<i0], as: UTF16.self)
            + String(decoding: units[(i1 + 1)...], as: UTF16.self)
    }

    private static func group(_ value: String, width: Int) -> String {
        let characters = Array(value.utf16)
        var i = characters.count
        var parts: [String] = []
        var g = 3
        var length = 0
        while i > 0 && g > 0 {
            if length + g + 1 > width { g = max(1, width - length) }
            let start = max(0, i - g)
            parts.append(String(decoding: characters[start..<i], as: UTF16.self))
            i -= g
            length += g + 1
            if length > width { break }
            g = 3
        }
        return parts.reversed().joined(separator: ",")
    }

    /// `+string` in JavaScript, for the strings this file builds: digits, a point, an exponent.
    private static func numeric(_ s: String) -> Double {
        s.isEmpty ? 0 : (Double(s) ?? .nan)
    }
}

// MARK: Precision helpers and scale tick formats

/// d3-format's `precisionFixed`, `precisionPrefix` and `precisionRound`
enum D3Precision {
    static func exponent(_ x: Double) -> Double {
        D3Format.decimalParts(abs(x), nil).map { Double($0.exponent) } ?? .nan
    }

    static func fixed(step: Double) -> Double {
        max(0, -exponent(abs(step)))
    }

    static func prefix(step: Double, value: Double) -> Double {
        max(
            0,
            max(-8, min(8, (exponent(value) / 3).rounded(.down))) * 3 - exponent(abs(step)))
    }

    static func round(step: Double, max maxValue: Double) -> Double {
        let step = abs(step)
        let rest = abs(maxValue) - step
        return Swift.max(0, exponent(rest) - exponent(step)) + 1
    }
}
