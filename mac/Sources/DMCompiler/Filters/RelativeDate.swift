import DMCore
import DMSpec

// Relative date filters: previous / this / next unit, last N, next N and unit to date (port of
// src/compiler/filters/relativeDate.ts). The range is worked out here from the anchor (today
// unless the filter says otherwise), so the SQL only compares against two fixed dates and the
// same "now" always gives the same answer. All of it is UTC integer arithmetic on `CivilDate`,
// never `Calendar` or `Date`, so a workbook gives the same days in every time zone.

/// A UTC moment, in whole seconds since 1970-01-01T00:00:00
struct Moment: Hashable, Sendable {
    var seconds: Int

    private static let day = 86_400

    init(seconds: Int) {
        self.seconds = seconds
    }

    init(date: CivilDate, secondOfDay: Int = 0) {
        seconds = date.daysSinceEpoch * Self.day + secondOfDay
    }

    private var dayNumber: Int { floorDivide(seconds, Self.day) }
    var secondOfDay: Int { seconds - dayNumber * Self.day }
    var date: CivilDate { CivilDate(daysSinceEpoch: dayNumber) }

    /// "2024-03-06" or "2024-03-06T13:05:00" (or with a space) as a moment. Like the web code,
    /// only the start of the text is read. `nil` when it isn't ISO or the day doesn't exist.
    init?(iso text: String) {
        let bytes = Array(text.utf8)
        func number(_ from: Int, _ count: Int) -> Int? {
            guard from + count <= bytes.count else { return nil }
            var value = 0
            for byte in bytes[from..<(from + count)] {
                guard byte >= 0x30 && byte <= 0x39 else { return nil }
                value = value * 10 + Int(byte - 0x30)
            }
            return value
        }
        guard let year = number(0, 4), bytes.count >= 10, bytes[4] == 0x2D, bytes[7] == 0x2D,
            let month = number(5, 2), let day = number(8, 2),
            let date = CivilDate(year: year, month: month, day: day)
        else { return nil }
        var clock = 0
        if bytes.count > 10, bytes[10] == 0x54 || bytes[10] == 0x20, bytes.count >= 16,
            bytes[13] == 0x3A, let hour = number(11, 2), let minute = number(14, 2)
        {
            var second = 0
            if bytes.count >= 19, bytes[16] == 0x3A, let value = number(17, 2) { second = value }
            guard hour < 24, minute < 60, second < 60 else { return nil }
            clock = hour * 3600 + minute * 60 + second
        }
        self.init(date: date, secondOfDay: clock)
    }

    /// `2024-03-06`, or `2024-03-06T13:05:00` when the time matters
    func iso(withTime: Bool) -> String {
        guard withTime else { return date.iso }
        func pad(_ value: Int) -> String { value < 10 ? "0\(value)" : "\(value)" }
        let clock = secondOfDay
        return "\(date.iso)T\(pad(clock / 3600)):\(pad(clock % 3600 / 60)):\(pad(clock % 60))"
    }
}

private func floorDivide(_ value: Int, _ divisor: Int) -> Int {
    let quotient = value / divisor
    return value % divisor < 0 ? quotient - 1 : quotient
}

func isSubDay(_ unit: DateTrunc) -> Bool {
    unit == .hour || unit == .minute || unit == .second
}

/// The start of the unit that holds `moment`. Weeks start on the data source's first day.
func truncated(_ moment: Moment, _ unit: DateTrunc, weekStart: WeekStart) -> Moment {
    let date = moment.date
    switch unit {
    case .year: return Moment(date: CivilDate(year: date.year, month: 1, day: 1)!)
    case .quarter:
        return Moment(
            date: CivilDate(year: date.year, month: date.month - (date.month - 1) % 3, day: 1)!)
    case .month: return Moment(date: CivilDate(year: date.year, month: date.month, day: 1)!)
    case .week:
        return Moment(date: date.startOfWeek(weekStart: weekStart == .sunday ? 0 : 1))
    case .day: return Moment(date: date)
    case .hour: return Moment(date: date, secondOfDay: moment.secondOfDay / 3600 * 3600)
    case .minute: return Moment(date: date, secondOfDay: moment.secondOfDay / 60 * 60)
    case .second: return moment
    }
}

/// `moment` moved by `count` units. Only called on truncated moments, so months never overflow.
func adding(_ moment: Moment, _ unit: DateTrunc, _ count: Int) -> Moment {
    let clock = moment.secondOfDay
    switch unit {
    case .year: return Moment(date: moment.date.adding(years: count), secondOfDay: clock)
    case .quarter: return Moment(date: moment.date.adding(months: 3 * count), secondOfDay: clock)
    case .month: return Moment(date: moment.date.adding(months: count), secondOfDay: clock)
    case .week: return Moment(seconds: moment.seconds + 7 * 86_400 * count)
    case .day: return Moment(seconds: moment.seconds + 86_400 * count)
    case .hour: return Moment(seconds: moment.seconds + 3_600 * count)
    case .minute: return Moment(seconds: moment.seconds + 60 * count)
    case .second: return Moment(seconds: moment.seconds + count)
    }
}

/// The range a relative date filter keeps, from `start` up to but not including `end`. "Last 3
/// months" and "next 3 months" both include the current month, like Tableau. "To date" runs up to
/// and including the anchor's day (or second, for hours, minutes and seconds).
func relativeDateRange(
    unit: DateTrunc, mode: RelativeDateMode, n: Int, anchor: Moment, weekStart: WeekStart
) -> (start: Moment, end: Moment) {
    let current = truncated(anchor, unit, weekStart: weekStart)
    switch mode {
    case .previous: return (adding(current, unit, -1), current)
    case .this: return (current, adding(current, unit, 1))
    case .next: return (adding(current, unit, 1), adding(current, unit, 2))
    case .lastN: return (adding(current, unit, 1 - n), adding(current, unit, 1))
    case .nextN: return (current, adding(current, unit, n))
    case .toDate:
        let step: DateTrunc = isSubDay(unit) ? .second : .day
        return (current, adding(truncated(anchor, step, weekStart: weekStart), step, 1))
    }
}
