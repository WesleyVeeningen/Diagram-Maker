import DMCore
import Foundation

/// `Number.prototype.toFixed`, `toExponential` and `toPrecision` as V8 writes them.
///
/// d3-format is built on those three, and their rounding is not printf's: when the exact binary
/// value sits halfway between two results JavaScript picks the larger, printf picks the even one.
/// So the digits come from printf with thirty more places than asked for (a double is exact far
/// sooner than that, so a tie really is `5000...`) and the rounding is done here, half up.
enum JSNumberText {
    /// Digits `d1 d2 d3...` and the exponent `e` so that `x = d1.d2d3... × 10^e`, for finite `x > 0`.
    /// `precision` is the number of significant digits, `nil` for the shortest that read back.
    static func exponentialParts(_ x: Double, precision: Int?) -> (digits: [UInt8], exponent: Int) {
        guard let precision else { return shortestParts(x) }
        let extra = 30
        let text = String(format: "%.\(precision - 1 + extra)e", x)
        let (mantissa, exponentText) = split(text, at: "e")
        var digits = mantissa.utf8.filter { $0 != UInt8(ascii: ".") }
        var exponent = Int(exponentText) ?? 0
        let roundUp = digits.count > precision && digits[precision] >= UInt8(ascii: "5")
        digits.removeSubrange(precision...)
        if roundUp, increment(&digits) {
            digits.insert(UInt8(ascii: "1"), at: 0)
            digits.removeLast()
            exponent += 1
        }
        return (digits, exponent)
    }

    private static func shortestParts(_ x: Double) -> (digits: [UInt8], exponent: Int) {
        let text = "\(x)"
        var exponent = 0
        var mantissa = Substring(text)
        if let marker = text.firstIndex(where: { $0 == "e" || $0 == "E" }) {
            mantissa = text[text.startIndex..<marker]
            exponent = Int(text[text.index(after: marker)...]) ?? 0
        }
        let parts = mantissa.split(separator: ".", omittingEmptySubsequences: false)
        let whole = parts[0]
        let fraction = parts.count > 1 ? parts[1] : ""
        var digits = Array((whole + fraction).utf8)
        var n = whole.count + exponent
        while digits.first == UInt8(ascii: "0") && digits.count > 1 {
            digits.removeFirst()
            n -= 1
        }
        while digits.count > 1 && digits.last == UInt8(ascii: "0") { digits.removeLast() }
        return (digits, n - 1)
    }

    /// Adds one to a digit string. Returns true when it carried out of the first digit
    /// (the digits are then all zeros).
    private static func increment(_ digits: inout [UInt8]) -> Bool {
        var i = digits.count - 1
        while i >= 0 {
            if digits[i] == UInt8(ascii: "9") {
                digits[i] = UInt8(ascii: "0")
                i -= 1
            } else {
                digits[i] += 1
                return false
            }
        }
        return true
    }

    private static func split(_ text: String, at marker: Character) -> (String, String) {
        guard let index = text.firstIndex(of: marker) else { return (text, "") }
        return (String(text[..<index]), String(text[text.index(after: index)...]))
    }

    /// `x.toFixed(p)` for finite `x >= 0` (the callers pass the absolute value).
    static func toFixed(_ x: Double, _ p: Int) -> String {
        if x >= 1e21 { return jsString(x) }
        let text = String(format: "%.\(p + 30)f", x)
        let (whole, fraction) = split(text, at: ".")
        var digits = Array(whole.utf8) + Array(fraction.utf8.prefix(p))
        let next = fraction.utf8.count > p ? Array(fraction.utf8)[p] : UInt8(ascii: "0")
        if next >= UInt8(ascii: "5"), increment(&digits) { digits.insert(UInt8(ascii: "1"), at: 0) }
        let split = digits.count - p
        var out = String(decoding: digits[..<split], as: UTF8.self)
        if p > 0 { out += "." + String(decoding: digits[split...], as: UTF8.self) }
        return out
    }

    /// `x.toExponential(p)` for finite `x >= 0`.
    static func toExponential(_ x: Double, _ p: Int?) -> String {
        if x == 0 {
            let zeros = String(repeating: "0", count: p ?? 0)
            return (p ?? 0) > 0 ? "0.\(zeros)e+0" : "0e+0"
        }
        let (digits, exponent) = exponentialParts(x, precision: p.map { $0 + 1 })
        var out = String(decoding: digits[..<1], as: UTF8.self)
        if digits.count > 1 { out += "." + String(decoding: digits[1...], as: UTF8.self) }
        return out + "e" + (exponent < 0 ? "-" : "+") + String(abs(exponent))
    }

    /// `x.toPrecision(p)` for finite `x >= 0`.
    static func toPrecision(_ x: Double, _ p: Int) -> String {
        if x == 0 { return p > 1 ? "0." + String(repeating: "0", count: p - 1) : "0" }
        let (digits, e) = exponentialParts(x, precision: p)
        let text = String(decoding: digits, as: UTF8.self)
        if e < -6 || e >= p {
            var out = String(text.prefix(1))
            if p > 1 { out += "." + text.dropFirst() }
            return out + "e" + (e < 0 ? "-" : "+") + String(abs(e))
        }
        if e == p - 1 { return text }
        if e >= 0 { return String(text.prefix(e + 1)) + "." + text.dropFirst(e + 1) }
        return "0." + String(repeating: "0", count: -(e + 1)) + text
    }
}
