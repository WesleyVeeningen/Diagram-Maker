import DMCore
import DMSpec
import Foundation

// Axis scales: maps a value to 0...1 along a pane, and picks ticks that fit the pane.
// A port of src/render/axes.ts, with the d3-scale pieces it calls.

struct Tick: Hashable, Sendable {
    var norm: Double
    var label: String
}

struct AxisScale: Sendable {
    var axis: Axis
    var title: String
    var time: Bool
    /// The domain after rounding to ticks. Time axes count ms since the epoch.
    var domain: (Double, Double)
    /// Where zero sits, clamped into the domain: the baseline for bars and areas
    var zero: Double
    var ticks: [Tick]

    /// 0 at the low end of the domain, 1 at the high end. NaN when the value isn't on the axis.
    func norm(_ value: Scalar) -> Double {
        let x: Double
        if time {
            x = parseTime(value)
        } else if case .number(let n) = value {
            x = n
        } else {
            return .nan
        }
        if x.isNaN { return .nan }
        let span = domain.1 - domain.0
        return span != 0 ? (x - domain.0) / span : (span.isNaN ? .nan : 0.5)
    }
}

/// Minimum px between ticks. Vertical labels are one line high; horizontal ones are wide.
private func spacing(_ orientation: Axis.Orientation) -> Double {
    orientation == .x ? 80 : 40
}

/// Builds the scale for one axis drawn `length` px long. The tick count comes from the length,
/// and a quantitative domain is rounded out to those ticks (`nice`), so the gridlines end on
/// round numbers.
func axisScale(
    _ axis: Axis, info: FieldInfo?, length: Double, measure: MeasureText, tickFont: String
) -> AxisScale {
    let title = info?.label ?? axis.field
    var count = max(2, (length / spacing(axis.orientation)).rounded(.down))

    if case .dates(let from, let to) = axis.domain {
        let lo = jsRoundLocal(parseISOTime(from))
        var hi = jsRoundLocal(parseISOTime(to))
        if !(hi > lo) { hi = lo + 86_400_000 }
        let make: (Double) -> [Tick] = { n in
            UTCTicks.ticks(lo, hi, n).map {
                Tick(norm: ($0 - lo) / (hi - lo), label: calendarTickLabel($0))
            }
        }
        var ticks = make(count)
        while axis.orientation == .x, count > 2, overlaps(ticks, length, measure, tickFont) {
            count -= 1
            ticks = make(count)
        }
        return AxisScale(
            axis: axis, title: title, time: true, domain: (lo, hi), zero: 0, ticks: ticks)
    }

    guard case .numbers(var lo, var hi) = axis.domain else { fatalError("unreachable") }
    if lo == hi {
        lo = min(0, lo)
        hi = hi == 0 ? 1 : max(0, hi)
    }
    func make(_ n: Double) -> (domain: (Double, Double), ticks: [Tick]) {
        let domain = D3Ticks.nice((lo, hi), count: n)
        // A date part has no values between its whole numbers: no tick at 2023.5
        var values = D3Ticks.ticks(domain.0, domain.1, n)
        if case .integer? = info?.format { values = values.filter { $0 == $0.rounded() } }
        let format = TickFormat(
            maxAbs: max(abs(domain.0), abs(domain.1)), format: info?.format)
        let span = domain.1 - domain.0
        let ticks = values.map { v in
            Tick(norm: span != 0 ? (v - domain.0) / span : 0.5, label: format(v))
        }
        return (domain, ticks)
    }
    var built = make(count)
    while axis.orientation == .x, count > 2, overlaps(built.ticks, length, measure, tickFont) {
        count -= 1
        built = make(count)
    }
    let (a, b) = built.domain
    var scale = AxisScale(
        axis: axis, title: title, time: false, domain: (a, b), zero: 0, ticks: built.ticks)
    let span = b - a
    let zeroNorm = span != 0 ? (0 - a) / span : 0.5
    scale.zero = a > 0 ? 0 : b < 0 ? 1 : zeroNorm
    return scale
}

private func overlaps(_ ticks: [Tick], _ length: Double, _ measure: MeasureText, _ font: String)
    -> Bool
{
    guard ticks.count > 1 else { return false }
    for i in 1..<ticks.count {
        let gap = (ticks[i].norm - ticks[i - 1].norm) * length
        let need = (measure(ticks[i].label, font) + measure(ticks[i - 1].label, font)) / 2
        if need + 8 > gap { return true }
    }
    return false
}

private let formatMillisecond = D3TimeFormat(".%L")
private let formatSecond = D3TimeFormat(":%S")
private let formatMinute = D3TimeFormat("%I:%M")
private let formatHour = D3TimeFormat("%I %p")
private let formatDay = D3TimeFormat("%a %d")
private let formatWeek = D3TimeFormat("%b %d")
private let formatMonth = D3TimeFormat("%B")
private let formatYear = D3TimeFormat("%Y")

/// `scaleUtc().tickFormat()`: the label shows only what is not implied by the tick's position
func calendarTickLabel(_ t: Double) -> String {
    if TimeInterval.second.floor(t) < t { return formatMillisecond(t) }
    if TimeInterval.minute.floor(t) < t { return formatSecond(t) }
    if TimeInterval.hour.floor(t) < t { return formatMinute(t) }
    if TimeInterval.day.floor(t) < t { return formatHour(t) }
    if TimeInterval.month.floor(t) < t {
        return TimeInterval.sunday.floor(t) < t ? formatDay(t) : formatWeek(t)
    }
    if TimeInterval.year.floor(t) < t { return formatMonth(t) }
    return formatYear(t)
}

func jsRoundLocal(_ v: Double) -> Double {
    if !v.isFinite || v == 0 { return v }
    let f = v.rounded(.down)
    return v - f >= 0.5 ? f + 1 : f
}
