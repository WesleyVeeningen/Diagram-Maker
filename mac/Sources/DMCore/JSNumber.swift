/// `String(number)` in JavaScript, as V8 writes it: the shortest digits that read back as the
/// same double, `5` and not `5.0`, `1e+21` and not `1e21`, `-0` as `0`.
///
/// Swift's `description` already finds the shortest digits (and the closest of the shortest),
/// so the digits come from there and only the layout is redone, with the rules of
/// ECMAScript's `Number::toString`.
public func jsString(_ value: Double) -> String {
    if value.isNaN { return "NaN" }
    if value == 0 { return "0" }
    if value.isInfinite { return value < 0 ? "-Infinity" : "Infinity" }
    if value < 0 { return "-" + jsString(-value) }

    // Swift prints "123.456", "1.0", "1e-05", "1.2345e+20" or "5e-324": digits, a point, an
    // optional exponent. Take them apart into `digits` and the decimal exponent `n`, so that
    // value = 0.digits × 10^n, which is the `k` and `n` of the ECMAScript algorithm.
    let text = "\(value)"
    let mantissa: Substring
    var exponent = 0
    if let marker = text.firstIndex(where: { $0 == "e" || $0 == "E" }) {
        mantissa = text[text.startIndex..<marker]
        exponent = Int(text[text.index(after: marker)...]) ?? 0
    } else {
        mantissa = text[...]
    }
    let parts = mantissa.split(separator: ".", omittingEmptySubsequences: false)
    let whole = parts[0]
    let fraction = parts.count > 1 ? parts[1] : ""

    var digits = Array((whole + fraction).utf8)
    var n = whole.count + exponent
    while digits.first == UInt8(ascii: "0") {
        digits.removeFirst()
        n -= 1
    }
    while digits.last == UInt8(ascii: "0") { digits.removeLast() }
    let k = digits.count
    let zero = UInt8(ascii: "0")

    var out: [UInt8] = []
    if k <= n && n <= 21 {
        out = digits + [UInt8](repeating: zero, count: n - k)
    } else if 0 < n && n <= 21 {
        out = Array(digits[..<n]) + [UInt8(ascii: ".")] + Array(digits[n...])
    } else if -6 < n && n <= 0 {
        out = [zero, UInt8(ascii: ".")] + [UInt8](repeating: zero, count: -n) + digits
    } else {
        let power = n - 1
        out = [digits[0]]
        if k > 1 { out += [UInt8(ascii: ".")] + digits[1...] }
        out += [UInt8(ascii: "e"), power < 0 ? UInt8(ascii: "-") : UInt8(ascii: "+")]
        out += Array(String(abs(power)).utf8)
    }
    return String(decoding: out, as: UTF8.self)
}

/// `Math.round`: halves go towards +∞ (`-2.5` gives `-2`, `2.5` gives `3`), `-0.2` gives `-0`,
/// and `0.49999999999999994` gives `0` (adding 0.5 and flooring would give 1).
public func jsRound(_ value: Double) -> Double {
    if !value.isFinite || value == 0 { return value }
    let floor = value.rounded(.down)
    let result = value - floor >= 0.5 ? floor + 1 : floor
    if result == 0 && value < 0 { return -0.0 }
    return result
}
