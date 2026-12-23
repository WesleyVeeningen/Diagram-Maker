import Foundation

// Summary statistics and the distributions behind confidence intervals and p-values (port of
// src/render/analytics/stats.ts). Pure functions over plain number arrays. Quantiles interpolate
// the way DuckDB's quantile_cont does (type 7), so the numbers match the engine's own. An empty
// input gives NaN, like the web.

public enum Stats {
    public static func sum(_ values: [Double]) -> Double {
        var total = 0.0
        for value in values { total += value }
        return total
    }

    public static func mean(_ values: [Double]) -> Double {
        values.isEmpty ? .nan : sum(values) / Double(values.count)
    }

    public static func min(_ values: [Double]) -> Double {
        var low = Double.infinity
        for value in values where value < low { low = value }
        return values.isEmpty ? .nan : low
    }

    public static func max(_ values: [Double]) -> Double {
        var high = -Double.infinity
        for value in values where value > high { high = value }
        return values.isEmpty ? .nan : high
    }

    public static func sorted(_ values: [Double]) -> [Double] { values.sorted() }

    /// Linear interpolation between the closest ranks, `p` in 0...1 (quantile_cont)
    public static func quantileSorted(_ ascending: [Double], _ p: Double) -> Double {
        let n = ascending.count
        if n == 0 { return .nan }
        let position = Double(n - 1) * Swift.min(1, Swift.max(0, p))
        let lower = Int(position.rounded(.down))
        let upper = Int(position.rounded(.up))
        let weight = position - Double(lower)
        return ascending[lower] + (ascending[upper] - ascending[lower]) * weight
    }

    public static func quantile(_ values: [Double], _ p: Double) -> Double {
        quantileSorted(sorted(values), p)
    }

    public static func median(_ values: [Double]) -> Double { quantile(values, 0.5) }

    /// Sample (n - 1, stddev_samp) or population (n, stddev_pop) standard deviation
    public static func stddev(_ values: [Double], sample: Bool) -> Double {
        let n = values.count
        if n == 0 || (sample && n < 2) { return .nan }
        let average = mean(values)
        var squares = 0.0
        for value in values { squares += (value - average) * (value - average) }
        return (squares / Double(sample ? n - 1 : n)).squareRoot()
    }

    // MARK: Distributions

    /// ln Γ(x), Lanczos approximation (g = 7, n = 9), good to ~15 digits for x > 0
    private static let lanczos: [Double] = [
        0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
        -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
        1.5056327351493116e-7,
    ]

    public static func logGamma(_ x: Double) -> Double {
        if x < 0.5 { return log(Double.pi / sin(Double.pi * x)) - logGamma(1 - x) }
        let z = x - 1
        var a = lanczos[0]
        let t = z + 7.5
        for i in 1..<9 { a += lanczos[i] / (z + Double(i)) }
        return 0.5 * log(2 * Double.pi) + (z + 0.5) * log(t) - t + log(a)
    }

    /// Continued fraction for the incomplete beta function (Numerical Recipes, betacf)
    private static func betaContinuedFraction(_ a: Double, _ b: Double, _ x: Double) -> Double {
        let tiny = 1e-300
        var c = 1.0
        var d = 1 - (a + b) * x / (a + 1)
        if abs(d) < tiny { d = tiny }
        d = 1 / d
        var h = d
        for step in 1...300 {
            let m = Double(step)
            let m2 = 2 * m
            var aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2))
            d = 1 + aa * d
            if abs(d) < tiny { d = tiny }
            c = 1 + aa / c
            if abs(c) < tiny { c = tiny }
            d = 1 / d
            h *= d * c
            aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1))
            d = 1 + aa * d
            if abs(d) < tiny { d = tiny }
            c = 1 + aa / c
            if abs(c) < tiny { c = tiny }
            d = 1 / d
            let delta = d * c
            h *= delta
            if abs(delta - 1) < 1e-15 { break }
        }
        return h
    }

    /// Regularized incomplete beta I_x(a, b)
    public static func incompleteBeta(_ x: Double, _ a: Double, _ b: Double) -> Double {
        if x <= 0 { return 0 }
        if x >= 1 { return 1 }
        let front = exp(
            logGamma(a + b) - logGamma(a) - logGamma(b) + a * log(x) + b * log(1 - x))
        if x < (a + 1) / (a + b + 2) { return front * betaContinuedFraction(a, b, x) / a }
        return 1 - front * betaContinuedFraction(b, a, 1 - x) / b
    }

    /// P(T <= t) for Student's t with `df` degrees of freedom
    public static func studentTCdf(_ t: Double, _ df: Double) -> Double {
        let tail = 0.5 * incompleteBeta(df / (df + t * t), df / 2, 0.5)
        return t >= 0 ? 1 - tail : tail
    }

    /// The t with P(T <= t) = p. Bisection on the CDF: slow-ish, exact enough, never diverges.
    public static func studentTQuantile(_ p: Double, _ df: Double) -> Double {
        if !(df > 0) || !(p > 0 && p < 1) { return .nan }
        if p == 0.5 { return 0 }
        var low = -1e3
        var high = 1e3
        for _ in 0..<200 {
            let middle = (low + high) / 2
            if studentTCdf(middle, df) < p { low = middle } else { high = middle }
            if high - low < 1e-12 { break }
        }
        return (low + high) / 2
    }

    /// P(F > f) for the F distribution: the p-value of an F test
    public static func fSurvival(_ f: Double, _ df1: Double, _ df2: Double) -> Double {
        if !(f > 0) { return 1 }
        if !f.isFinite { return 0 }
        return incompleteBeta(df2 / (df2 + df1 * f), df2 / 2, df1 / 2)
    }

    /// P(X <= k) for X ~ Binomial(n, 1/2)
    private static func binomialHalfCdf(_ k: Int, _ n: Int) -> Double {
        var total = 0.0
        var logChoose = 0.0
        for i in 0...k {
            if i > 0 { logChoose += log(Double(n - i + 1) / Double(i)) }
            total += exp(logChoose + Double(n) * log(0.5))
        }
        return total
    }

    /// Confidence interval around the mean: mean ± t · s / √n
    public static func meanInterval(_ values: [Double], _ level: Double) -> (Double, Double)? {
        let n = values.count
        if n < 2 { return nil }
        let half =
            studentTQuantile(1 - (1 - level) / 2, Double(n - 1))
            * (stddev(values, sample: true) / Double(n).squareRoot())
        let average = mean(values)
        return (average - half, average + half)
    }

    /// Distribution-free interval around the median from order statistics: the widest pair of
    /// ranks (j, n + 1 - j) whose binomial coverage is still at least `level`
    public static func medianInterval(_ values: [Double], _ level: Double) -> (Double, Double)? {
        let n = values.count
        if n < 2 { return nil }
        let ascending = sorted(values)
        var rank = 0
        for j in 1...(n / 2) {
            // Coverage of [x(j), x(n + 1 - j)] = 1 - 2 · P(X <= j - 1)
            if 1 - 2 * binomialHalfCdf(j - 1, n) >= level { rank = j } else { break }
        }
        // Too few values for the level: fall back to the full range
        if rank == 0 { return (ascending[0], ascending[n - 1]) }
        return (ascending[rank - 1], ascending[n - rank])
    }
}
