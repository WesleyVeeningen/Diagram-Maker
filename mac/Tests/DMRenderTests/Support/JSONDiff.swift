import DMCore
import Foundation

/// Differences between a golden and what the Swift code produced. Numbers match within
/// `tolerance` (0.01 px for a scene); a path's numbers are compared the same way.
func jsonDiff(
    _ expected: JSONValue, _ actual: JSONValue, tolerance: Double = 0.01, limit: Int = 8
) -> [String] {
    var out: [String] = []
    func walk(_ a: JSONValue, _ b: JSONValue, _ path: String) {
        if out.count >= limit { return }
        switch (a, b) {
        case (.number(let x), .number(let y)):
            if !(abs(x - y) <= tolerance || x == y) {
                out.append("\(path): expected \(x), got \(y)")
            }
        case (.string(let x), .string(let y)):
            if x != y, !pathsMatch(x.string, y.string, tolerance) {
                out.append(
                    "\(path): expected \(x.string.debugDescription), got \(y.string.debugDescription)"
                )
            }
        case (.bool(let x), .bool(let y)):
            if x != y { out.append("\(path): expected \(x), got \(y)") }
        case (.null, .null): break
        case (.array(let x), .array(let y)):
            if x.count != y.count {
                out.append("\(path): expected \(x.count) items, got \(y.count)")
                return
            }
            for (i, pair) in zip(x, y).enumerated() { walk(pair.0, pair.1, "\(path)[\(i)]") }
        case (.object(let x), .object(let y)):
            let kx = Set(x.keys)
            let ky = Set(y.keys)
            if kx != ky {
                let missing = kx.subtracting(ky).map(\.string).sorted()
                let extra = ky.subtracting(kx).map(\.string).sorted()
                out.append("\(path): missing keys \(missing), extra keys \(extra)")
                return
            }
            for key in x.keys { walk(x[key]!, y[key]!, path + "." + key.string) }
        default:
            out.append("\(path): expected \(a.kind), got \(b.kind)")
        }
    }
    walk(expected, actual, "$")
    return out
}

/// Two SVG paths of straight segments that differ only by less than the tolerance
private func pathsMatch(_ a: String, _ b: String, _ tolerance: Double) -> Bool {
    guard a.hasPrefix("M"), b.hasPrefix("M") else { return false }
    func parse(_ s: String) -> (skeleton: String, numbers: [Double]) {
        var skeleton = ""
        var numbers: [Double] = []
        var current = ""
        func flush() {
            if !current.isEmpty, let v = Double(current) { numbers.append(v) }
            current = ""
        }
        for c in s {
            if c.isNumber || c == "." || c == "-" || c == "e" || c == "+" {
                current.append(c)
            } else {
                flush()
                skeleton.append(c)
            }
        }
        flush()
        return (skeleton, numbers)
    }
    let x = parse(a)
    let y = parse(b)
    guard x.skeleton == y.skeleton, x.numbers.count == y.numbers.count else { return false }
    return zip(x.numbers, y.numbers).allSatisfy { abs($0 - $1) <= tolerance }
}
