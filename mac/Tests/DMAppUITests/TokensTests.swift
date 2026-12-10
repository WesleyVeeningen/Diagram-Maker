import DMCore
import Testing

@testable import DMAppUI

/// The Swift tokens against fixtures/golden/model/tokens.json, which the web writes from
/// src/ui/theme/tokens.ts. A change on either side without the other fails here.
@Suite struct TokensTests {
    let golden: JSONValue

    init() throws {
        golden = try #require(try Fixtures.json("fixtures/golden/model/tokens.json")["tokens"])
    }

    func hex(_ path: String...) -> String? {
        var value: JSONValue? = golden
        for key in path { value = value?[key] }
        return value?.stringValue
    }

    @Test func `surfaces and ink, light and dark`() {
        let pairs: [(String, KeyPath<Palette, HexColor>)] = [
            ("app", \.app), ("panel", \.panel), ("canvas", \.canvas), ("sunken", \.sunken),
            ("raised", \.raised), ("ink1", \.ink1), ("ink2", \.ink2), ("ink3", \.ink3),
            ("chartGrid", \.chartGrid), ("chartAxis", \.chartAxis),
        ]
        for (theme, palette) in [("light", Tokens.light), ("dark", Tokens.dark)] {
            for (key, path) in pairs {
                #expect(palette[keyPath: path].hex == hex("ui", theme, key), "\(theme).\(key)")
                #expect(palette[keyPath: path].alpha == 1)
            }
            #expect(palette.canvas.hex == hex("chartSurface", theme))
            #expect(palette.otherSeries.hex == hex("otherSeries", theme))
            for status in ["good", "warning", "serious", "critical"] {
                let ours: HexColor =
                    switch status {
                    case "good": palette.statusGood
                    case "warning": palette.statusWarning
                    case "serious": palette.statusSerious
                    default: palette.statusCritical
                    }
                #expect(ours.hex == hex("status", theme, status), "\(theme) status \(status)")
            }
        }
    }

    @Test func `categorical palette keeps its order`() {
        for (theme, palette) in [("light", Tokens.light), ("dark", Tokens.dark)] {
            let expected = golden["categorical"]?[theme]?.arrayValue.compactMap(\.stringValue)
            #expect(palette.categorical.map(\.hex) == expected, "\(theme)")
        }
        let names = golden["categoricalNames"]?.arrayValue.compactMap(\.stringValue)
        #expect(Tokens.categoricalNames == names)
    }

    @Test func `violet, sequential and the accent roles`() {
        for (step, color) in Tokens.violet {
            #expect(color.hex == hex("violet", "\(step)"), "violet \(step)")
        }
        #expect(
            Tokens.violet.count
                == golden["violet"].map { if case .object(let o) = $0 { o.count } else { 0 } })
        let sequential = golden["sequential"]?.arrayValue.compactMap(\.stringValue)
        #expect(Tokens.sequential.map(\.hex) == sequential)
        // design.md: 500 fills, 600 (light) and 400 (dark) draw lines and the focus ring
        #expect(Tokens.light.accent == Tokens.violet[500])
        #expect(Tokens.light.accentStrong == Tokens.violet[600])
        #expect(Tokens.dark.accentStrong == Tokens.violet[400])
        #expect(Tokens.light.focusRing == Tokens.light.accentStrong)
        #expect(Tokens.dark.focusRing == Tokens.dark.accentStrong)
    }

    @Test func `type, space, radius and motion`() {
        let sizes: [(String, Double)] = [
            ("xs", Tokens.FontSize.xs), ("sm", Tokens.FontSize.sm), ("md", Tokens.FontSize.md),
            ("lg", Tokens.FontSize.lg), ("xl", Tokens.FontSize.xl), ("xxl", Tokens.FontSize.xxl),
        ]
        for (key, size) in sizes {
            #expect(golden["fontSize"]?[key]?.numberValue == size, "fontSize.\(key)")
        }
        for (index, space) in Tokens.space.enumerated() {
            #expect(golden["space"]?["\(index)"]?.numberValue == Double(space), "space.\(index)")
        }
        let radii: [(String, Double)] = [
            ("pill", Tokens.Radius.pill), ("control", Tokens.Radius.control),
            ("panel", Tokens.Radius.panel), ("window", Tokens.Radius.window),
        ]
        for (key, radius) in radii {
            #expect(golden["radius"]?[key]?.numberValue == radius, "radius.\(key)")
        }
        #expect(golden["motion"]?["fast"]?.numberValue == Tokens.Duration.fast * 1000)
        #expect(golden["motion"]?["base"]?.numberValue == Tokens.Duration.base * 1000)
        #expect(golden["motion"]?["slow"]?.numberValue == Tokens.Duration.slow * 1000)
        func bezier(_ points: [Double]) -> String {
            "cubic-bezier(\(points.map { $0 == 1 || $0 == 0 ? String(Int($0)) : String($0) }.joined(separator: ", ")))"
        }
        #expect(golden["motion"]?["easeOut"]?.stringValue == bezier(Tokens.Easing.easeOut))
        #expect(
            golden["motion"]?["easeOutStrong"]?.stringValue == bezier(Tokens.Easing.easeOutStrong))
        #expect(golden["motion"]?["easeInOut"]?.stringValue == bezier(Tokens.Easing.easeInOut))
    }

    @Test func `nothing in the UI runs longer than 300 ms`() {
        #expect(
            [Tokens.Duration.fast, Tokens.Duration.base, Tokens.Duration.slow].allSatisfy {
                $0 <= 0.3
            })
        #expect(Tokens.settleResponse <= 0.3)
    }
}
