import Foundation

/// A colour as d3-color reads it: 0...255 channels and an opacity. Parses what the design
/// tokens and the test theme use: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`
/// in the comma and the space-slash forms, `hsl()`, and a few names.
public struct CSSColor: Hashable, Sendable {
    public var r: Double
    public var g: Double
    public var b: Double
    public var opacity: Double

    public init(r: Double, g: Double, b: Double, opacity: Double = 1) {
        self.r = r
        self.g = g
        self.b = b
        self.opacity = opacity
    }

    public init?(_ text: String) {
        let s = text.trimmingCharacters(in: .whitespaces).lowercased()
        if s.hasPrefix("#") {
            guard let c = Self.parseHex(String(s.dropFirst())) else { return nil }
            self = c
        } else if s.hasPrefix("rgb") {
            guard let c = Self.parseFunction(s) else { return nil }
            self = c
        } else if s.hasPrefix("hsl") {
            guard let c = Self.parseHSL(s) else { return nil }
            self = c
        } else if let hex = Self.named[s] {
            self = Self.parseHex(hex)!
        } else if s == "transparent" {
            self = CSSColor(r: 0, g: 0, b: 0, opacity: 0)
        } else {
            return nil
        }
    }

    private static let named: [String: String] = [
        "white": "ffffff", "black": "000000", "red": "ff0000", "green": "008000",
        "blue": "0000ff", "gray": "808080", "grey": "808080", "orange": "ffa500",
    ]

    private static func parseHex(_ h: String) -> CSSColor? {
        guard h.allSatisfy(\.isHexDigit), let n = Int(h, radix: 16) else { return nil }
        switch h.count {
        case 3:
            return CSSColor(
                r: Double((n >> 8 & 0xf) | (n >> 4 & 0xf0)), g: Double((n >> 4 & 0xf) | (n & 0xf0)),
                b: Double((n & 0xf) << 4 | (n & 0xf)))
        case 4:
            return CSSColor(
                r: Double((n >> 12 & 0xf) | (n >> 8 & 0xf0)),
                g: Double((n >> 8 & 0xf) | (n >> 4 & 0xf0)),
                b: Double((n >> 4 & 0xf) | (n & 0xf0)),
                opacity: Double((n & 0xf) << 4 | (n & 0xf)) / 255)
        case 6:
            return CSSColor(
                r: Double(n >> 16 & 0xff), g: Double(n >> 8 & 0xff), b: Double(n & 0xff))
        case 8:
            return CSSColor(
                r: Double(n >> 24 & 0xff), g: Double(n >> 16 & 0xff), b: Double(n >> 8 & 0xff),
                opacity: Double(n & 0xff) / 255)
        default: return nil
        }
    }

    /// The numbers inside `name( ... )`, split on commas, spaces and a slash
    private static func arguments(_ s: String) -> [String]? {
        guard let open = s.firstIndex(of: "("), s.hasSuffix(")") else { return nil }
        let inner = s[s.index(after: open)..<s.index(before: s.endIndex)]
        let parts = inner.split(whereSeparator: { $0 == "," || $0 == " " || $0 == "/" })
        return parts.map(String.init)
    }

    private static func channel(_ text: String) -> Double? {
        if text.hasSuffix("%") { return Double(text.dropLast()).map { $0 * 2.55 } }
        return Double(text)
    }

    private static func alpha(_ text: String) -> Double? {
        if text.hasSuffix("%") { return Double(text.dropLast()).map { $0 / 100 } }
        return Double(text)
    }

    private static func parseFunction(_ s: String) -> CSSColor? {
        guard let a = arguments(s), a.count == 3 || a.count == 4,
            let r = channel(a[0]), let g = channel(a[1]), let b = channel(a[2])
        else { return nil }
        let opacity = a.count == 4 ? alpha(a[3]) : 1
        guard let opacity else { return nil }
        return CSSColor(r: r, g: g, b: b, opacity: opacity)
    }

    private static func parseHSL(_ s: String) -> CSSColor? {
        guard let a = arguments(s), a.count == 3 || a.count == 4,
            let h = Double(a[0].replacingOccurrences(of: "deg", with: "")),
            let sat = Double(a[1].replacingOccurrences(of: "%", with: "")),
            let light = Double(a[2].replacingOccurrences(of: "%", with: ""))
        else { return nil }
        let opacity = a.count == 4 ? (alpha(a[3]) ?? 1) : 1
        let hue = (h.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(
            dividingBy: 360)
        let s1 = sat / 100
        let l1 = light / 100
        let c = (1 - abs(2 * l1 - 1)) * s1
        let x = c * (1 - abs((hue / 60).truncatingRemainder(dividingBy: 2) - 1))
        let m = l1 - c / 2
        let (r, g, b): (Double, Double, Double)
        switch hue {
        case ..<60: (r, g, b) = (c, x, 0)
        case ..<120: (r, g, b) = (x, c, 0)
        case ..<180: (r, g, b) = (0, c, x)
        case ..<240: (r, g, b) = (0, x, c)
        case ..<300: (r, g, b) = (x, 0, c)
        default: (r, g, b) = (c, 0, x)
        }
        return CSSColor(r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255, opacity: opacity)
    }

    /// d3's `formatRgb`: `rgb(r, g, b)`, or `rgba(r, g, b, a)` when not opaque
    public var cssString: String {
        let a = opacity.isNaN ? 1 : max(0, min(1, opacity))
        func i(_ v: Double) -> String {
            let rounded = jsRoundLocal(v)
            return String(Int(max(0, min(255, rounded.isNaN ? 0 : rounded))))
        }
        return a == 1
            ? "rgb(\(i(r)), \(i(g)), \(i(b)))"
            : "rgba(\(i(r)), \(i(g)), \(i(b)), \(Self.number(a)))"
    }

    private static func number(_ v: Double) -> String {
        v == v.rounded() ? String(Int(v)) : "\(v)"
    }

    /// Channels as 0...1 and the opacity, for a backend
    public var components: (r: Double, g: Double, b: Double, a: Double) {
        func clamp(_ v: Double) -> Double { max(0, min(255, v.isNaN ? 0 : v)) / 255 }
        return (clamp(r), clamp(g), clamp(b), opacity.isNaN ? 1 : max(0, min(1, opacity)))
    }
}

/// `scaleLinear<string>().domain(...).range(colours).clamp(true)`: piecewise RGB interpolation,
/// returning colours as strings in the form d3 writes them (`rgb(238, 238, 255)`).
struct ColorRamp: Sendable {
    private let domain: [Double]
    private let stops: [CSSColor]
    private let raw: [String]

    init(domain: [Double], range: [String]) {
        var domain = domain
        var raw = range
        // Reverse descending domains
        if let last = domain.last, let first = domain.first, last < first {
            domain.reverse()
            raw.reverse()
        }
        self.domain = domain
        self.raw = raw
        self.stops = raw.map { CSSColor($0) ?? CSSColor(r: .nan, g: .nan, b: .nan) }
    }

    func callAsFunction(_ input: Double) -> String {
        let n = min(domain.count, stops.count)
        if n == 0 { return "" }
        if n == 1 { return stops[0].cssString }
        let x = max(domain[0], min(domain[n - 1], input))
        if x.isNaN { return stops[0].cssString }
        // bisectRight(domain, x, 1, n - 1) - 1
        var lo = 1
        var hi = n - 1
        while lo < hi {
            let mid = (lo + hi) / 2
            if domain[mid] > x { hi = mid } else { lo = mid + 1 }
        }
        let i = lo - 1
        let span = domain[i + 1] - domain[i]
        let t = span != 0 ? (x - domain[i]) / span : (span.isNaN ? .nan : 0.5)
        let a = stops[i]
        let b = stops[i + 1]
        func mix(_ p: Double, _ q: Double) -> Double {
            let d = q - p
            return d != 0 ? p + t * d : (p.isNaN ? q : p)
        }
        return CSSColor(
            r: mix(a.r, b.r), g: mix(a.g, b.g), b: mix(a.b, b.b),
            opacity: a.opacity + t * (b.opacity - a.opacity)
        ).cssString
    }
}
