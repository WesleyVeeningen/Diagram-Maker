import DMCore
import DMSpec
import Foundation

// Bins (calculations.md §8): equal-width buckets of a numeric field, a discrete dimension
// (port of src/calc/params/bins.ts). Bucket k holds origin + k·size <= x < origin + (k+1)·size
// and is labelled by its lower bound:
//
//   FLOOR((x - origin) / size) * size + origin
//
// Bins are anchored at 0 (origin 0), so −1 with size 10 is in bin −10 and NULL stays NULL.

private func numberSql(_ value: Double) throws(ParamError) -> String {
    guard value.isFinite else { throw ParamError("Can't use \(jsString(value)) in a query") }
    return jsString(value)
}

/// The bin of `x` (an SQL expression) for a resolved size. The compiler's `binSql(_:size:)` is the
/// origin-0 case of this one.
public func binSql(_ x: String, size: Double, origin: Double) throws(ParamError) -> String {
    let step = try numberSql(size)
    if origin == 0 { return "FLOOR(\(x) / \(step)) * \(step)" }
    let from = try numberSql(origin)
    return "FLOOR((\(x) - \(from)) / \(step)) * \(step) + \(from)"
}

/// The bin size: a number or the current value of a parameter. It must be above zero.
public func binSize(_ field: BinField, _ parameters: [Parameter]) -> Result<Double, ParamError> {
    let name = field.base.name.string
    switch resolveNumber(field.size, parameters) {
    case .failure(let error):
        return .failure(ParamError("Bin \"\(name)\": \(error.message)"))
    case .success(let size):
        guard size > 0 else {
            return .failure(
                ParamError("Bin \"\(name)\" needs a size above 0 (it is \(jsString(size)))"))
        }
        return .success(size)
    }
}

/// Which bin a value falls in. The same rule as `binSql`, for tests and the bins dialog.
public func binOf(_ value: Double?, size: Double, origin: Double = 0) -> Double? {
    guard let value else { return nil }
    return ((value - origin) / size).rounded(.down) * size + origin
}

/// A suggested size for a field with values from min to max over n rows. The bin count follows
/// calculations.md §8 (3 + log2(n)·ln(n), unverified), and the size is rounded up to 1, 2 or 5
/// times a power of ten so bin labels read well.
public func suggestBinSize(min: Double, max: Double, count n: Int) -> Double {
    let range = max - min
    guard range.isFinite, range > 0, n >= 2 else { return 1 }
    let count = 3 + log2(Double(n)) * log(Double(n))
    return niceStep(range / count)
}

public func niceStep(_ raw: Double) -> Double {
    guard raw > 0 else { return 1 }
    let power = pow(10, log10(raw).rounded(.down))
    let fraction = raw / power
    let nice: Double = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
    return toPrecision12(nice * power)
}
