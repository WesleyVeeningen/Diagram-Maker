import DMCore
import Foundation

/// d3-array's tick functions: `ticks`, `tickIncrement`, `tickStep` and the `nice` rounding.
enum D3Ticks {
    private static let e10 = 50.0.squareRoot()
    private static let e5 = 10.0.squareRoot()
    private static let e2 = 2.0.squareRoot()

    private static func spec(_ start: Double, _ stop: Double, _ count: Double) -> (
        Double, Double, Double
    ) {
        let step = (stop - start) / max(0, count)
        let power = log10(step).rounded(.down)
        let error = step / pow(10, power)
        let factor = error >= e10 ? 10.0 : error >= e5 ? 5.0 : error >= e2 ? 2.0 : 1.0
        var i1: Double
        var i2: Double
        var inc: Double
        if power < 0 {
            inc = pow(10, -power) / factor
            i1 = jsRound(start * inc)
            i2 = jsRound(stop * inc)
            if i1 / inc < start { i1 += 1 }
            if i2 / inc > stop { i2 -= 1 }
            inc = -inc
        } else {
            inc = pow(10, power) * factor
            i1 = jsRound(start / inc)
            i2 = jsRound(stop / inc)
            if i1 * inc < start { i1 += 1 }
            if i2 * inc > stop { i2 -= 1 }
        }
        if i2 < i1 && 0.5 <= count && count < 2 { return spec(start, stop, count * 2) }
        return (i1, i2, inc)
    }

    static func ticks(_ start: Double, _ stop: Double, _ count: Double) -> [Double] {
        guard count > 0 else { return [] }
        if start == stop { return [start] }
        let reverse = stop < start
        let (i1, i2, inc) = reverse ? spec(stop, start, count) : spec(start, stop, count)
        guard i2 >= i1 else { return [] }
        let n = Int(i2 - i1) + 1
        var out = [Double](repeating: 0, count: n)
        for i in 0..<n {
            let k = reverse ? i2 - Double(i) : i1 + Double(i)
            out[i] = inc < 0 ? k / -inc : k * inc
        }
        return out
    }

    static func tickIncrement(_ start: Double, _ stop: Double, _ count: Double) -> Double {
        spec(start, stop, count).2
    }

    static func tickStep(_ start: Double, _ stop: Double, _ count: Double) -> Double {
        let reverse = stop < start
        let inc = reverse ? tickIncrement(stop, start, count) : tickIncrement(start, stop, count)
        return (reverse ? -1 : 1) * (inc < 0 ? 1 / -inc : inc)
    }

    /// `scaleLinear().domain([start, stop]).nice(count)`: the domain rounded out to tick values.
    /// Like d3, it keeps the domain it was given when the rounding does not settle.
    static func nice(_ domain: (Double, Double), count: Double) -> (Double, Double) {
        var (start, stop) = domain
        let flipped = stop < start
        if flipped { swap(&start, &stop) }
        var prestep: Double?
        var iterations = 10
        while iterations > 0 {
            iterations -= 1
            let step = tickIncrement(start, stop, count)
            if step == prestep { return flipped ? (stop, start) : (start, stop) }
            if step > 0 {
                start = (start / step).rounded(.down) * step
                stop = (stop / step).rounded(.up) * step
            } else if step < 0 {
                start = (start * step).rounded(.up) / step
                stop = (stop * step).rounded(.down) / step
            } else {
                break
            }
            prestep = step
        }
        return domain
    }
}
