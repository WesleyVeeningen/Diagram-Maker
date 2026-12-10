import DMSpec
import Foundation

// Trend models fitted by least squares (port of src/render/analytics/regression.ts;
// filters-analytics.md §4.5).
//
// Every model is a linear fit after a transform:
//   linear       y      = b0 + b1·x
//   logarithmic  y      = b0 + b1·ln x          (x > 0)
//   exponential  ln y   = b0 + b1·x             (y > 0)
//   power        ln y   = b0 + b1·ln x          (x > 0, y > 0)
//   polynomial   y      = b0 + b1·x + … + bd·x^d
// R² and the p-value (F test of the model against a constant) are those of the fit in the
// transformed space, like regr_r2(ln y, x) for exponential. Points a model can't take (log of
// zero or less) are dropped, and counted.
//
// The fit runs on x centred and scaled to about -1..1 and is solved by Householder QR, so a
// degree 8 polynomial over dates in milliseconds still solves cleanly.

public enum TrendModelType: String, Hashable, Sendable, CaseIterable {
    case linear, logarithmic, exponential, power, polynomial

    var logX: Bool { self == .logarithmic || self == .power }
    var logY: Bool { self == .exponential || self == .power }
}

/// What to fit
public struct TrendFitModel: Hashable, Sendable {
    public var type: TrendModelType
    /// Polynomial only, 2 to 8. After fitting, the degree used; `nil` for the other types.
    public var degree: Int?
    public var forceZeroIntercept: Bool

    public init(type: TrendModelType, degree: Int? = nil, forceZeroIntercept: Bool = false) {
        self.type = type
        self.degree = degree
        self.forceZeroIntercept = forceZeroIntercept
    }

    /// The spec's model, as a fit asks for it
    public init(_ model: TrendModel, forceZeroIntercept: Bool) {
        switch model {
        case .linear: self.init(type: .linear, forceZeroIntercept: forceZeroIntercept)
        case .logarithmic: self.init(type: .logarithmic, forceZeroIntercept: forceZeroIntercept)
        case .exponential: self.init(type: .exponential, forceZeroIntercept: forceZeroIntercept)
        case .power: self.init(type: .power, forceZeroIntercept: forceZeroIntercept)
        case .polynomial(let degree):
            self.init(type: .polynomial, degree: degree, forceZeroIntercept: forceZeroIntercept)
        }
    }
}

public struct TrendFit: Hashable, Sendable {
    public var model: TrendFitModel
    /// Points used, and points the model had to drop (log of a value <= 0)
    public var n: Int
    public var dropped: Int
    /// Coefficients for x in its own units, lowest power first. For exponential and power the fit
    /// is of ln y, so y = e^b0 · e^(b1·x) and y = e^b0 · x^b1.
    public var coefficients: [Double]
    public var rSquared: Double
    public var pValue: Double
    /// Degrees of freedom of the model and of the residuals, SSE and MSE (Describe Trend Model)
    public var dfModel: Int
    public var dfResidual: Int
    public var sse: Double
    public var mse: Double

    // The fit in its own scaled space: coefficients of u = (t - shift) / scale
    let scaled: [Double]
    let shift: Double
    let scale: Double
    /// (XᵀX)⁻¹ of the scaled basis, for the confidence interval
    let gram: [[Double]]
    let powers: [Int]
    let intercept: Bool

    private func fitted(_ t: Double) -> Double {
        var total = 0.0
        let u = (t - shift) / scale
        for p in scaled.indices.reversed() { total = total * u + scaled[p] }
        return total
    }

    private func toX(_ x: Double) -> Double { model.type.logX ? log(x) : x }
    private func fromY(_ y: Double) -> Double { model.type.logY ? exp(y) : y }

    public func predict(_ x: Double) -> Double {
        if model.type.logX && x <= 0 { return .nan }
        return fromY(fitted(toX(x)))
    }

    /// Confidence interval of the fitted line at x, or `nil` without residual freedom
    public func interval(_ x: Double, level: Double) -> (Double, Double)? {
        if !(dfResidual > 0) || (model.type.logX && x <= 0) { return nil }
        let u = (toX(x) - shift) / scale
        let v = powers.map { pow(u, Double($0)) }
        var variance = 0.0
        for i in v.indices {
            for j in v.indices { variance += v[i] * gram[i][j] * v[j] }
        }
        let half =
            Stats.studentTQuantile(1 - (1 - level) / 2, Double(dfResidual))
            * (mse * variance).squareRoot()
        let center = fitted(toX(x))
        return (fromY(center - half), fromY(center + half))
    }

    /// The model as text, highest power first: `y = 0.21·x^2 - 3.4·x + 120`
    public func equation(_ format: (Double) -> String) -> String {
        let b0 = coefficients[0]
        let b1 = coefficients.count > 1 ? coefficients[1] : 0
        if model.type == .exponential { return "y = \(format(exp(b0))) · e^(\(format(b1))·x)" }
        if model.type == .power { return "y = \(format(exp(b0))) · x^\(format(b1))" }
        let term = model.type == .logarithmic ? "ln(x)" : "x"
        var parts: [String] = []
        for p in coefficients.indices.reversed() {
            if p == 0 && !intercept { continue }
            let c = coefficients[p]
            let variable = p == 0 ? "" : p == 1 ? term : "\(term)^\(p)"
            let sign = parts.isEmpty ? (c < 0 ? "-" : "") : c < 0 ? " - " : " + "
            parts.append("\(sign)\(format(abs(c)))\(variable.isEmpty ? "" : "·" + variable)")
        }
        return "y = \(parts.joined())"
    }
}

/// Least squares through Householder QR. Returns R (upper triangular, k × k) and the
/// coefficients, or `nil` when the columns are dependent.
private func solveLeastSquares(_ columns: [[Double]], _ y: [Double]) -> (
    coefficients: [Double], r: [[Double]]
)? {
    let k = columns.count
    let n = y.count
    var a = columns
    var b = y
    for j in 0..<k {
        var norm = 0.0
        for i in j..<n { norm += a[j][i] * a[j][i] }
        norm = norm.squareRoot()
        if norm == 0 { return nil }
        let alpha = a[j][j] > 0 ? -norm : norm
        var v = [Double](repeating: 0, count: n)
        for i in j..<n { v[i] = a[j][i] }
        v[j] -= alpha
        var vv = 0.0
        for i in j..<n { vv += v[i] * v[i] }
        if vv == 0 { continue }
        func reflect(_ column: inout [Double]) {
            var dot = 0.0
            for i in j..<n { dot += v[i] * column[i] }
            let factor = 2 * dot / vv
            for i in j..<n { column[i] -= factor * v[i] }
        }
        for c in j..<k { reflect(&a[c]) }
        reflect(&b)
    }
    let r = (0..<k).map { i in (0..<k).map { j in j >= i ? a[j][i] : 0 } }
    let largest = (0..<k).map { abs(r[$0][$0]) }.max() ?? 0
    var coefficients = [Double](repeating: 0, count: k)
    for i in stride(from: k - 1, through: 0, by: -1) {
        if abs(r[i][i]) <= largest * 1e-12 { return nil }
        var total = b[i]
        for j in (i + 1)..<k { total -= r[i][j] * coefficients[j] }
        coefficients[i] = total / r[i][i]
    }
    return (coefficients, r)
}

/// (RᵀR)⁻¹ = (XᵀX)⁻¹ from the upper triangular R
private func inverseGram(_ r: [[Double]]) -> [[Double]] {
    let k = r.count
    // R⁻¹ by back substitution, column by column
    var inv = [[Double]](repeating: [Double](repeating: 0, count: k), count: k)
    for c in 0..<k {
        for i in stride(from: k - 1, through: 0, by: -1) {
            var total = i == c ? 1.0 : 0.0
            for j in (i + 1)..<k { total -= r[i][j] * inv[j][c] }
            inv[i][c] = total / r[i][i]
        }
    }
    // R⁻¹ R⁻ᵀ
    return (0..<k).map { i in
        (0..<k).map { j in
            var total = 0.0
            for m in 0..<k { total += inv[i][m] * inv[j][m] }
            return total
        }
    }
}

/// Σ c_i·((x - shift) / scale)^i as plain coefficients of x
private func expandPolynomial(_ scaled: [Double], shift: Double, scale: Double) -> [Double] {
    var result = [Double](repeating: 0, count: scaled.count)
    for (power, coefficient) in scaled.enumerated() {
        // ((x - shift) / scale)^power = Σ_j C(power, j) x^j (-shift)^(power - j) / scale^power
        var choose = 1.0
        for j in 0...power {
            if j > 0 { choose = choose * Double(power - j + 1) / Double(j) }
            result[j] +=
                coefficient * choose * pow(-shift, Double(power - j)) / pow(scale, Double(power))
        }
    }
    return result
}

/// The least squares fit of `model` to the points, or `nil` with too few usable points or
/// dependent columns (every x the same, say)
public func fitTrend(_ points: [(x: Double, y: Double)], _ model: TrendFitModel) -> TrendFit? {
    let type = model.type
    let degree = type == .polynomial ? min(8, max(2, model.degree ?? 2)) : 1
    let intercept = !model.forceZeroIntercept

    var xs: [Double] = []
    var ys: [Double] = []
    var dropped = 0
    for point in points {
        if !point.x.isFinite || !point.y.isFinite { continue }
        if (type.logX && point.x <= 0) || (type.logY && point.y <= 0) {
            dropped += 1
            continue
        }
        xs.append(type.logX ? log(point.x) : point.x)
        ys.append(type.logY ? log(point.y) : point.y)
    }
    let n = xs.count
    let k = degree + (intercept ? 1 : 0)
    if n < k + 1 { return nil }

    // Centre and scale x. A forced zero intercept must keep x = 0 where it is.
    var low = Double.infinity
    var high = -Double.infinity
    for x in xs {
        if x < low { low = x }
        if x > high { high = x }
    }
    let shift = intercept ? (low + high) / 2 : 0
    let spread = max(abs(high - shift), abs(low - shift))
    let scale = spread == 0 ? 1 : spread
    let powers = (0...degree).filter { intercept || $0 > 0 }
    let columns = powers.map { p in xs.map { pow(($0 - shift) / scale, Double(p)) } }

    guard let solved = solveLeastSquares(columns, ys) else { return nil }
    var scaled = [Double](repeating: 0, count: degree + 1)
    for (i, p) in powers.enumerated() { scaled[p] = solved.coefficients[i] }
    let coefficients = expandPolynomial(scaled, shift: shift, scale: scale)

    func fitted(_ t: Double) -> Double {
        var total = 0.0
        let u = (t - shift) / scale
        for p in scaled.indices.reversed() { total = total * u + scaled[p] }
        return total
    }

    var sse = 0.0
    for i in 0..<n {
        let residual = ys[i] - fitted(xs[i])
        sse += residual * residual
    }
    let average = ys.reduce(0, +) / Double(n)
    var sst = 0.0
    for y in ys { sst += intercept ? (y - average) * (y - average) : y * y }
    let dfModel = degree
    let dfResidual = n - k
    let mse = dfResidual > 0 ? sse / Double(dfResidual) : .nan
    let rSquared = sst > 0 ? 1 - sse / sst : 1
    let f = (sst - sse) / Double(dfModel) / mse
    let pValue =
        dfResidual > 0
        ? (sse == 0 ? 0 : Stats.fSurvival(f, Double(dfModel), Double(dfResidual))) : .nan

    return TrendFit(
        model: TrendFitModel(
            type: type, degree: type == .polynomial ? degree : nil,
            forceZeroIntercept: model.forceZeroIntercept),
        n: n, dropped: dropped, coefficients: coefficients, rSquared: rSquared, pValue: pValue,
        dfModel: dfModel, dfResidual: dfResidual, sse: sse, mse: mse, scaled: scaled,
        shift: shift, scale: scale, gram: inverseGram(solved.r), powers: powers,
        intercept: intercept)
}
