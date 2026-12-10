import DMCore
import Foundation
import Testing

@testable import DMCalc

@Suite struct RobustnessTests {
    /// A tiny generator so a failure can be replayed
    private struct Generator: RandomNumberGenerator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return state
        }
    }

    private static let pieces = [
        "IF", "THEN", "ELSE", "ELSEIF", "END", "CASE", "WHEN", "AND", "OR", "NOT", "IN", "TRUE",
        "NULL", "FIXED", "INCLUDE", "EXCLUDE", "SUM", "AVG", "RANK", "DATEADD", "[Sales]",
        "[Region",
        "]]", "[Parameters].[Top N]", "(", ")", "{", "}", ",", ":", ".", "+", "-", "*", "/", "%",
        "^", "=", "==", "!=", "<>", "<", "<=", ">", ">=", "1", "2.5", ".5", "1e", "1e+", "1e999",
        "'a", "\"b\"", "''", "#2024-01-01#", "#", "//", "/*", "*/", " ", "\n", "\u{1F600}", "é",
        "\u{301}", "@", "$", "\\", "\0",
    ]

    private func exercise(_ source: String) {
        let result = checkFormula(source, Fixtures.everything)
        if let ast = result.ast { _ = toSExpr(ast) }
        _ = parse(source)
    }

    @Test func `random strings never trap`() {
        var generator = Generator(state: 91)
        for _ in 0..<20_000 {
            var text = ""
            for _ in 0..<Int.random(in: 0..<24, using: &generator) {
                text += Self.pieces.randomElement(using: &generator)!
            }
            exercise(text)
        }
    }

    @Test func `random code units never trap`() {
        var generator = Generator(state: 7)
        for _ in 0..<5_000 {
            let units = (0..<Int.random(in: 0..<40, using: &generator)).map { _ in
                UInt16.random(in: 0...0x2FF, using: &generator)
                    | (Bool.random(using: &generator) ? 0xD800 : 0)
            }
            let source = JSString(units: units)
            let result = checkFormula(source, Fixtures.everything)
            for diagnostic in result.diagnostics {
                #expect(0 <= diagnostic.from && diagnostic.from <= diagnostic.to)
                #expect(diagnostic.to <= units.count)
            }
        }
    }

    @Test func `every prefix of every golden formula never traps`() throws {
        for group in CalcGoldenTests.groups {
            let golden = try Fixtures.json("golden/calc/\(group).json")
            for entry in golden["cases"]?.array ?? [] {
                guard let formula = entry["formula"]?.text else { continue }
                let units = Array(formula.utf16)
                for end in 0...units.count {
                    let source = JSString(units: Array(units[..<end]))
                    let result = checkFormula(source, Fixtures.everything)
                    for diagnostic in result.diagnostics {
                        #expect(diagnostic.to <= end)
                    }
                }
            }
        }
    }

    @Test func `deep nesting is an error`() {
        for (open, close) in [("(", ")"), ("NOT ", ""), ("- ", ""), ("SUM(", ")"), ("IF ", "")] {
            let source =
                String(repeating: open, count: 100_000) + "1"
                + String(repeating: close, count: 100_000)
            let result = parse(source)
            #expect(result.ast == nil)
            #expect(result.diagnostics.count == 1)
        }
        // A chain of terms is fine up to the depth limit, which no 10,000 character formula reaches
        let chain = String(repeating: "1+", count: maxExpressionDepth + 10) + "1"
        #expect(parse(chain).diagnostics.first?.message == "The calculation is nested too deeply.")
    }

    /// A worker thread of the Swift runtime has 512 KB of stack. The deepest tree the parser
    /// accepts must parse, check, print and free inside that.
    @Test func `the deepest accepted tree fits a 512 KB stack`() async throws {
        let sources = [
            String(repeating: "1+", count: maxExpressionDepth - 2) + "1",
            String(repeating: "1+", count: 5_000) + "1",
            String(repeating: "(", count: maxNesting - 2) + "1"
                + String(repeating: ")", count: maxNesting - 2),
            String(repeating: "NOT ", count: maxNesting - 2) + "TRUE",
            String(repeating: "SUM(", count: maxNesting - 2) + "1"
                + String(repeating: ")", count: maxNesting - 2),
            String(repeating: "IF TRUE THEN ", count: 150) + "1"
                + String(repeating: " END", count: 150),
        ]
        let outcome = await withCheckedContinuation {
            (continuation: CheckedContinuation<[Int], Never>) in
            let thread = Thread {
                var sizes: [Int] = []
                for source in sources {
                    let result = checkFormula(source, Fixtures.everything)
                    sizes.append(result.ast.map { toSExpr($0).count } ?? -1)
                }
                continuation.resume(returning: sizes)
            }
            thread.stackSize = 512 * 1024
            thread.start()
        }
        #expect(outcome.allSatisfy { $0 > 0 }, "\(outcome)")
    }

    @Test func `checking a 10,000 character formula takes under 10 ms`() throws {
        var terms: [String] = []
        while terms.joined(separator: " + ").count < 10_000 {
            terms.append("SUM([Sales] * [Quantity])")
        }
        let source = terms.joined(separator: " + ")
        #expect(source.count >= 10_000)

        // The first run warms the catalog and the lazily built tables
        _ = checkFormula(source, Fixtures.everything)
        let clock = ContinuousClock()
        var best = Duration.seconds(1)
        for _ in 0..<5 {
            let elapsed = clock.measure {
                let result = checkFormula(source, Fixtures.everything)
                #expect(result.diagnostics.isEmpty)
            }
            best = min(best, elapsed)
        }
        #expect(best < .milliseconds(10), "took \(best)")
    }
}
