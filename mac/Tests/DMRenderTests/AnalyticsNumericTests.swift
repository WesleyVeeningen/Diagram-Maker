import DMCore
import DMRender
import Foundation
import Testing

/// The analytics math against the web's numeric goldens (`fixtures/golden/numeric`): every trend
/// model's fields, the summary statistics behind reference lines and distribution bands, and the
/// special functions under confidence intervals and p-values. The goldens round to 9 significant
/// digits, so numbers compare within a relative tolerance. NaN is written as null.
@Suite struct AnalyticsNumericTests {
    /// Equal to the golden's 9 significant digits, or both not a number
    static func close(_ actual: Double, _ golden: JSONValue?, tolerance: Double = 1e-7) -> Bool {
        guard let golden, let want = golden.number else {
            return !actual.isFinite && (golden?.isNull ?? true)
        }
        return abs(actual - want) <= tolerance * abs(want) + 1e-12
    }

    static let regressions: [JSONValue] = {
        (try? Fixtures.json("fixtures/golden/numeric/regressions.json"))?["cases"]?.array ?? []
    }()

    static func model(_ json: JSONValue) throws -> TrendFitModel {
        let type = try #require(TrendModelType(rawValue: json["type"]?.text ?? ""))
        return TrendFitModel(
            type: type, degree: json["degree"]?.number.map { Int($0) },
            forceZeroIntercept: json["forceZeroIntercept"]?.flag ?? false)
    }

    @Test func `the regression corpus is there`() {
        #expect(Self.regressions.count == 56)
    }

    @Test(arguments: 0..<56)
    func `a trend fit matches the web's`(index: Int) throws {
        let golden = try #require(Self.regressions.dropFirst(index).first)
        let name = "\(golden["data"]?.text ?? "?") \(golden["model"].map { "\($0)" } ?? "")"
        let points = try #require(golden["points"]?.array).map {
            (x: $0["x"]?.number ?? .nan, y: $0["y"]?.number ?? .nan)
        }
        let fit = fitTrend(points, try Self.model(try #require(golden["model"])))
        guard let want = golden["fit"], !want.isNull else {
            #expect(fit == nil, "\(name): the web fits nothing")
            return
        }
        let got = try #require(fit, "\(name): the web fits a model")
        #expect(got.model == (try Self.model(try #require(want["model"]))), "\(name)")
        #expect(Double(got.n) == want["n"]?.number, "\(name)")
        #expect(Double(got.dropped) == want["dropped"]?.number, "\(name)")
        #expect(Double(got.dfModel) == want["dfModel"]?.number, "\(name)")
        #expect(Double(got.dfResidual) == want["dfResidual"]?.number, "\(name)")
        let coefficients = try #require(want["coefficients"]?.array)
        #expect(got.coefficients.count == coefficients.count, "\(name)")
        // A coefficient that should be 0 comes out as rounding noise: compare it against the
        // size of the others
        let size = coefficients.compactMap(\.number).map(abs).max() ?? 1
        for (value, expected) in zip(got.coefficients, coefficients) {
            let want = try #require(expected.number)
            #expect(abs(value - want) <= 1e-7 * max(abs(want), size * 1e-6) + 1e-9, "\(name)")
        }
        // Exact fits have sse and mse of rounding noise; the web writes what its noise was
        let exact = (want["sse"]?.number ?? 1) < 1e-12
        for (key, value) in [("rSquared", got.rSquared), ("sse", got.sse), ("mse", got.mse)] {
            if exact && key != "rSquared" {
                #expect(abs(value) < 1e-9 || !value.isFinite, "\(name) \(key)")
            } else {
                #expect(Self.close(value, want[key]), "\(name) \(key): \(value) vs \(want[key]!)")
            }
        }
        if !exact {
            #expect(
                Self.close(got.pValue, want["pValue"], tolerance: 1e-6),
                "\(name) pValue: \(got.pValue) vs \(want["pValue"]!)")
        }
    }

    @Test func `a fit predicts on its own curve and its interval holds the line`() throws {
        let points = (0..<10).map { (x: Double($0), y: 3 + 2 * Double($0)) }
        let line = try #require(fitTrend(points, TrendFitModel(type: .linear)))
        #expect(abs(line.predict(20) - 43) < 1e-9)
        #expect(line.equation { String(format: "%.0f", $0) } == "y = 2·x + 3")

        let noisy = points.enumerated().map {
            ($0.element.x, $0.element.y + ($0.offset % 2 == 0 ? 0.5 : -0.5))
        }
        let fit = try #require(
            fitTrend(noisy.map { (x: $0.0, y: $0.1) }, TrendFitModel(type: .polynomial, degree: 2)))
        let (low, high) = try #require(fit.interval(4.5, level: 0.95))
        #expect(low < fit.predict(4.5) && fit.predict(4.5) < high)

        let growth = (1...8).map { (x: Double($0), y: 4 * pow(1.3, Double($0))) }
        let exponential = try #require(fitTrend(growth, TrendFitModel(type: .exponential)))
        #expect(abs(exponential.predict(10) - 4 * pow(1.3, 10)) < 1e-6)
        #expect(exponential.equation { String(format: "%.1f", $0) }.hasPrefix("y = 4.0 · e^("))
    }

    // MARK: Distributions

    static let distributions: [JSONValue] = {
        (try? Fixtures.json("fixtures/golden/numeric/distributions.json"))?["cases"]?.array ?? []
    }()

    @Test func `the summary statistics match the web's`() throws {
        #expect(Self.distributions.count == 7)
        for sample in Self.distributions {
            let name = sample["sample"]?.text ?? "?"
            let values = try #require(sample["values"]?.array).compactMap(\.number)
            #expect(Self.close(Stats.sum(values), sample["sum"]), "\(name) sum")
            #expect(Self.close(Stats.mean(values), sample["mean"]), "\(name) mean")
            #expect(Self.close(Stats.median(values), sample["median"]), "\(name) median")
            #expect(Self.close(Stats.min(values), sample["min"]), "\(name) min")
            #expect(Self.close(Stats.max(values), sample["max"]), "\(name) max")
            if values.count > 1 {
                #expect(
                    Self.close(Stats.stddev(values, sample: true), sample["stddevSample"]),
                    "\(name) stddev")
            }
            #expect(
                Self.close(Stats.stddev(values, sample: false), sample["stddevPopulation"]),
                "\(name) stddev pop")
            for quantile in try #require(sample["quantiles"]?.array) {
                let p = try #require(quantile["p"]?.number)
                #expect(
                    Self.close(Stats.quantile(values, p), quantile["value"]),
                    "\(name) quantile \(p)")
            }
            for (key, function) in [
                ("meanInterval", Stats.meanInterval), ("medianInterval", Stats.medianInterval),
            ] {
                for entry in try #require(sample[key]?.array) {
                    let level = try #require(entry["level"]?.number)
                    let interval = function(values, level)
                    guard let want = entry["interval"]?.array else {
                        #expect(interval == nil, "\(name) \(key) \(level)")
                        continue
                    }
                    let got = try #require(interval, "\(name) \(key) \(level)")
                    #expect(Self.close(got.0, want[0]), "\(name) \(key) \(level) low")
                    #expect(Self.close(got.1, want[1]), "\(name) \(key) \(level) high")
                }
            }
        }
    }

    @Test func `the special functions match the web's`() throws {
        let golden = try Fixtures.json("fixtures/golden/numeric/special-functions.json")
        func cases(_ key: String) throws -> [JSONValue] { try #require(golden[key]?.array) }
        func number(_ json: JSONValue, _ key: String) throws -> Double {
            try #require(json[key]?.number)
        }
        for entry in try cases("logGamma") {
            let value = Stats.logGamma(try number(entry, "x"))
            // ln Γ(1) and ln Γ(2) are 0 up to rounding noise
            #expect(abs(value - (try number(entry, "value"))) < 1e-12 * max(1, abs(value)))
        }
        for entry in try cases("studentTCdf") {
            #expect(
                Self.close(
                    Stats.studentTCdf(try number(entry, "t"), try number(entry, "df")),
                    entry["value"]))
        }
        for entry in try cases("studentTQuantile") {
            #expect(
                Self.close(
                    Stats.studentTQuantile(try number(entry, "p"), try number(entry, "df")),
                    entry["value"]))
        }
        for entry in try cases("fSurvival") {
            #expect(
                Self.close(
                    Stats.fSurvival(
                        try number(entry, "f"), try number(entry, "d1"), try number(entry, "d2")),
                    entry["value"]))
        }
        for entry in try cases("incompleteBeta") {
            #expect(
                Self.close(
                    Stats.incompleteBeta(
                        try number(entry, "x"), try number(entry, "a"), try number(entry, "b")),
                    entry["value"]))
        }
    }
}
