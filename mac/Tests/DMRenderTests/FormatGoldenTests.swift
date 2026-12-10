import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

/// `golden/format`: d3-format, d3-time-format, formatValue, tick formatters, compact and
/// approxMeasure, as the web writes them. Exact text, so U+2212 minus and all.
@Suite struct FormatGoldenTests {
    static func cases(_ name: String) -> [JSONValue] {
        (try? Fixtures.json("fixtures/golden/format/\(name).json"))?["cases"]?.array ?? []
    }

    static func number(_ json: JSONValue?, negativeZero: Bool = false) -> Double {
        let n = json?.number ?? 0
        return negativeZero && n == 0 ? -0.0 : n
    }

    @Test func `d3-format matches the web`() throws {
        let all = Self.cases("d3-format")
        #expect(all.count > 0)
        var checked = 0
        for c in all {
            let specifier = try #require(c["specifier"]?.text)
            let format = try? D3Format(specifier)
            for r in c["results"]?.array ?? [] {
                let value = Self.number(r["value"], negativeZero: r["negativeZero"]?.flag ?? false)
                let expected = r["text"]
                if expected?["invalid"]?.flag == true {
                    #expect(format == nil, "\(specifier) should be invalid")
                } else if let format {
                    #expect(format(value) == expected?.text, "\(specifier) of \(value)")
                } else {
                    Issue.record("\(specifier) failed to parse")
                }
                checked += 1
            }
        }
        #expect(checked > 500)
    }

    @Test func `d3-time-format matches the web`() throws {
        var checked = 0
        for c in Self.cases("d3-time-format") {
            let specifier = try #require(c["specifier"]?.text)
            let format = D3TimeFormat(specifier)
            for r in c["results"]?.array ?? [] {
                let ms = parseISOTime(r["time"]?.text ?? "")
                #expect(format(ms) == r["text"]?.text, "\(specifier) of \(r["time"]?.text ?? "")")
                checked += 1
            }
        }
        #expect(checked > 100)
    }

    @Test func `formatValue matches the web`() throws {
        var checked = 0
        for c in Self.cases("format-value") {
            let value: Scalar
            switch c["value"] {
            case .some(.string(let s)):
                value = c["infinite"]?.flag == true ? .number(.infinity) : .string(s)
            case .some(.number(let n)):
                value = .number(
                    Self.number(.number(n), negativeZero: c["negativeZero"]?.flag ?? false))
            case .some(.bool(let b)): value = .bool(b)
            default: value = .null
            }
            for r in c["results"]?.array ?? [] {
                let format = r["format"].flatMap(RenderInput.format)
                #expect(
                    formatValue(value, format) == r["text"]?.text,
                    "\(value) as \(String(describing: r["format"]))")
                checked += 1
            }
        }
        #expect(checked > 200)
    }

    @Test func `tick formatters match the web`() throws {
        var checked = 0
        for c in Self.cases("tick-formatter") {
            let format = c["format"].flatMap(RenderInput.format)
            let ticks = TickFormat(maxAbs: c["maxAbs"]?.number ?? 0, format: format)
            for t in c["ticks"]?.array ?? [] {
                #expect(
                    ticks(t["n"]?.number ?? 0) == t["text"]?.text,
                    "\(String(describing: c["format"]))")
                checked += 1
            }
        }
        #expect(checked > 50)
    }

    @Test func `compact matches the web`() {
        for c in Self.cases("compact") {
            #expect(compact(c["value"]?.number ?? 0) == c["text"]?.text)
        }
    }

    @Test func `approxMeasure matches the web`() {
        for c in Self.cases("approx-measure") {
            let width = approxMeasure(c["text"]?.text ?? "", c["font"]?.text ?? "")
            #expect(abs(width - (c["width"]?.number ?? 0)) < 1e-9, "\(c["text"]?.text ?? "")")
        }
    }

    @Test func `a year header reads 2023, never 2,023`() throws {
        #expect(formatValue(.number(1_672_531_200_000), .year) == "2023")
        #expect(formatValue(.number(2023), .integer) == "2023")
        #expect(formatValue(.number(2023), .number) == "2,023")
        // The compiler's date parts use the integer format.
        let ticks = TickFormat(maxAbs: 2030, format: .integer)
        #expect(ticks(2023) == "2023")
    }
}
