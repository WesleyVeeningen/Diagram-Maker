import DMCore
import Foundation

/// The calendar fields of a UTC instant, as JavaScript's `getUTC*` methods give them.
/// `nil` stands for an Invalid Date (NaN or out of the ±8.64e15 ms range).
struct UTCFields: Sendable {
    var year: Int
    /// 0 for January
    var month: Int
    var day: Int
    var hour: Int
    var minute: Int
    var second: Int
    var milli: Int
    /// 0 for Sunday
    var weekday: Int

    static let msPerDay = 86_400_000.0

    init?(ms: Double) {
        guard ms.isFinite, abs(ms) <= 8.64e15 else { return nil }
        let days = (ms / Self.msPerDay).rounded(.down)
        let inDay = Int(ms - days * Self.msPerDay)
        let civil = CivilDate(daysSinceEpoch: Int(days))
        year = civil.year
        month = civil.month - 1
        day = civil.day
        hour = inDay / 3_600_000
        minute = inDay / 60_000 % 60
        second = inDay / 1000 % 60
        milli = inDay % 1000
        // 1970-01-01 was a Thursday
        weekday = (((Int(days) + 4) % 7) + 7) % 7
    }
}

/// `Date.UTC(year, month, day, ...)` with JavaScript's overflow: a month of 12 is January of
/// the next year and a day of 0 is the last day of the previous month.
func utcMillis(year: Int, month: Int, day: Int = 1, msOfDay: Double = 0) -> Double {
    let y = year + Int((Double(month) / 12).rounded(.down))
    let m = ((month % 12) + 12) % 12
    let first = CivilDate(year: y, month: m + 1, day: 1) ?? CivilDate(daysSinceEpoch: 0)
    return Double(first.daysSinceEpoch + day - 1) * UTCFields.msPerDay + msOfDay
}

/// The d3-time UTC intervals a time axis needs: floor, offset, count and range, and the
/// filtered `every(k)` versions the tick chooser asks for.
struct TimeInterval: Sendable {
    enum Unit: Sendable {
        case millisecond, second, minute, hour, day
        case week(Int)
        case month, year
    }

    var unit: Unit
    /// `every(k)`: only every k-th boundary (by the unit's own field) counts.
    var every = 1

    static let second = TimeInterval(unit: .second)
    static let minute = TimeInterval(unit: .minute)
    static let hour = TimeInterval(unit: .hour)
    static let day = TimeInterval(unit: .day)
    static let sunday = TimeInterval(unit: .week(0))
    static let monday = TimeInterval(unit: .week(1))
    static let thursday = TimeInterval(unit: .week(4))
    static let month = TimeInterval(unit: .month)
    static let year = TimeInterval(unit: .year)

    private static let ms:
        (second: Double, minute: Double, hour: Double, day: Double, week: Double) =
            (1000, 60_000, 3_600_000, 86_400_000, 604_800_000)

    func every(_ step: Double) -> TimeInterval? {
        let k = step.rounded(.down)
        guard k.isFinite, k > 0 else { return nil }
        if k <= 1 { return self }
        var out = self
        out.every = Int(k)
        return out
    }

    // MARK: Plain (unfiltered) arithmetic

    private func baseFloor(_ t: Double) -> Double {
        switch unit {
        case .millisecond: return (t / Double(every)).rounded(.down) * Double(every)
        case .second: return (t / Self.ms.second).rounded(.down) * Self.ms.second
        case .minute: return (t / Self.ms.minute).rounded(.down) * Self.ms.minute
        case .hour: return (t / Self.ms.hour).rounded(.down) * Self.ms.hour
        case .day: return (t / Self.ms.day).rounded(.down) * Self.ms.day
        case .week(let first):
            let day = (t / Self.ms.day).rounded(.down)
            let weekday = ((Int(day) + 4) % 7 + 7) % 7
            return (day - Double((weekday + 7 - first) % 7)) * Self.ms.day
        case .month:
            guard let f = UTCFields(ms: t) else { return .nan }
            return utcMillis(year: f.year, month: f.month)
        case .year:
            guard let f = UTCFields(ms: t) else { return .nan }
            if every > 1 {
                let k = every
                let year = Int((Double(f.year) / Double(k)).rounded(.down)) * k
                return utcMillis(year: year, month: 0)
            }
            return utcMillis(year: f.year, month: 0)
        }
    }

    private func baseOffset(_ t: Double, _ step: Int) -> Double {
        switch unit {
        case .millisecond: return t + Double(step * every)
        case .second: return t + Double(step) * Self.ms.second
        case .minute: return t + Double(step) * Self.ms.minute
        case .hour: return t + Double(step) * Self.ms.hour
        case .day: return t + Double(step) * Self.ms.day
        case .week: return t + Double(step) * Self.ms.week
        case .month:
            guard let f = UTCFields(ms: t) else { return .nan }
            let inDay = t - (t / Self.ms.day).rounded(.down) * Self.ms.day
            return utcMillis(year: f.year, month: f.month + step, day: f.day, msOfDay: inDay)
        case .year:
            guard let f = UTCFields(ms: t) else { return .nan }
            let inDay = t - (t / Self.ms.day).rounded(.down) * Self.ms.day
            let by = step * (every > 1 ? every : 1)
            return utcMillis(year: f.year + by, month: f.month, day: f.day, msOfDay: inDay)
        }
    }

    /// Filtered intervals (`every(k)` on a unit with a field) test each boundary.
    private var isFiltered: Bool {
        guard every > 1 else { return false }
        switch unit {
        case .year, .millisecond, .week: return false
        default: return true
        }
    }

    private func test(_ t: Double) -> Bool {
        guard let f = UTCFields(ms: t) else { return false }
        let value: Int
        switch unit {
        case .second: value = f.second
        case .minute: value = f.minute
        case .hour: value = f.hour
        case .day: value = Int((t / Self.ms.day).rounded(.down))
        case .month: value = f.month
        default: return true
        }
        return value % every == 0
    }

    // MARK: Interval API

    func floor(_ t: Double) -> Double {
        guard isFiltered else { return baseFloor(t) }
        guard t.isFinite else { return t }
        var d = t
        var guardCount = 0
        while true {
            d = baseFloor(d)
            if test(d) || guardCount > 1_000 { return d }
            d -= 1
            guardCount += 1
        }
    }

    func offset(_ t: Double, _ step: Int = 1) -> Double {
        guard isFiltered else { return baseOffset(t, step) }
        var d = t
        var remaining = step
        if remaining < 0 {
            remaining += 1
            while remaining <= 0 {
                repeat { d = baseOffset(d, -1) } while !test(d)
                remaining += 1
            }
        } else {
            remaining -= 1
            while remaining >= 0 {
                repeat { d = baseOffset(d, 1) } while !test(d)
                remaining -= 1
            }
        }
        return d
    }

    func ceil(_ t: Double) -> Double {
        floor(offset(floor(t - 1), 1))
    }

    /// The boundaries from `start` (rounded up) up to but not including `stop`.
    func range(_ start: Double, _ stop: Double) -> [Double] {
        var out: [Double] = []
        var d = ceil(start)
        guard d < stop else { return out }
        var previous: Double
        repeat {
            previous = d
            out.append(previous)
            d = floor(offset(d, 1))
        } while previous < d && d < stop
        return out
    }

    /// `interval.count(start, end)`: whole boundaries between, after flooring both.
    func count(_ start: Double, _ end: Double) -> Double {
        let a = floor(start)
        let b = floor(end)
        switch unit {
        case .millisecond: return ((b - a) / Double(every)).rounded(.down)
        case .second: return ((b - a) / Self.ms.second).rounded(.down)
        case .minute: return ((b - a) / Self.ms.minute).rounded(.down)
        case .hour: return ((b - a) / Self.ms.hour).rounded(.down)
        case .day: return ((b - a) / Self.ms.day).rounded(.down)
        case .week: return ((b - a) / Self.ms.week).rounded(.down)
        case .month:
            guard let x = UTCFields(ms: a), let y = UTCFields(ms: b) else { return .nan }
            return Double(y.month - x.month + (y.year - x.year) * 12)
        case .year:
            guard let x = UTCFields(ms: a), let y = UTCFields(ms: b) else { return .nan }
            return Double(y.year - x.year)
        }
    }
}

// MARK: Tick choice (d3-time's `ticker`)

enum UTCTicks {
    private static let second = 1000.0
    private static let minute = 60_000.0
    private static let hour = 3_600_000.0
    private static let day = 86_400_000.0
    private static let week = 604_800_000.0
    private static let month = day * 30
    private static let year = day * 365

    private static let intervals: [(TimeInterval, Double, Double)] = [
        (.second, 1, second), (.second, 5, 5 * second), (.second, 15, 15 * second),
        (.second, 30, 30 * second),
        (.minute, 1, minute), (.minute, 5, 5 * minute), (.minute, 15, 15 * minute),
        (.minute, 30, 30 * minute),
        (.hour, 1, hour), (.hour, 3, 3 * hour), (.hour, 6, 6 * hour), (.hour, 12, 12 * hour),
        (.day, 1, day), (.day, 2, 2 * day),
        (.sunday, 1, week),
        (.month, 1, month), (.month, 3, 3 * month),
        (.year, 1, year),
    ]

    /// `utcTickInterval(start, stop, count)`
    static func interval(_ start: Double, _ stop: Double, _ count: Double) -> TimeInterval? {
        let target = abs(stop - start) / count
        // bisector(step).right: the first interval whose step is greater than the target
        var i = intervals.count
        for (index, entry) in intervals.enumerated() where entry.2 > target {
            i = index
            break
        }
        if i == intervals.count {
            return TimeInterval.year.every(
                D3Ticks.tickStep(start / year, stop / year, count))
        }
        if i == 0 {
            return TimeInterval(unit: .millisecond).every(
                max(D3Ticks.tickStep(start, stop, count), 1))
                ?? TimeInterval(unit: .millisecond)
        }
        let below = intervals[i - 1]
        let above = intervals[i]
        let chosen = target / below.2 < above.2 / target ? below : above
        return chosen.0.every(chosen.1)
    }

    /// `utcTicks(start, stop, count)`, inclusive of `stop`
    static func ticks(_ start: Double, _ stop: Double, _ count: Double) -> [Double] {
        let reverse = stop < start
        let (a, b) = reverse ? (stop, start) : (start, stop)
        guard let interval = interval(a, b, count) else { return [] }
        let out = interval.range(a, b + 1)
        return reverse ? out.reversed() : out
    }
}
