import DMCore
import DMSpec

// Date functions in DuckDB SQL with Tableau's meaning (port of src/calc/sql/dates.ts;
// calculations.md §1.4, architecture.md §7.2). Every helper takes SQL for its inputs and may
// repeat it, so callers pass plain expressions, not subqueries.

/// date or datetime: what a date helper needs to know about its input
enum DateType {
    case date, datetime
}

/// The words DATEPART, DATETRUNC, DATEADD, DATEDIFF and DATENAME take (`datePartWords`)
enum DatePartWord: String {
    case year, quarter, month, dayofyear, day, weekday, week, hour, minute, second
    case isoYear = "iso-year"
    case isoQuarter = "iso-quarter"
    case isoWeek = "iso-week"
    case isoWeekday = "iso-weekday"
}

/// Days since the start of the week: 0 is the week's first day
private func dayOfWeek(_ d: String, _ weekStart: WeekStart) -> String {
    weekStart == .sunday ? "dayofweek(\(d))" : "(isodow(\(d)) - 1)"
}

/// The first day of d's week, as a TIMESTAMP at midnight. DuckDB weeks start on Monday; shifting
/// by a day makes them start on Sunday.
private func weekStartOf(_ d: String, _ weekStart: WeekStart) -> String {
    if weekStart == .monday { return "date_trunc('week', \(d))" }
    return "(date_trunc('week', \(d) + INTERVAL 1 DAY) - INTERVAL 1 DAY)"
}

/// ISO 8601 quarter: weeks 1-13 are Q1, 14-26 Q2, 27-39 Q3, the rest (up to 53) Q4
private func isoQuarter(_ d: String) -> String {
    "least((weekofyear(\(d)) - 1) // 13 + 1, 4)"
}

/// Monday of ISO week 1, which is the week that holds January 4th
private func isoYearStart(_ d: String) -> String {
    "date_trunc('week', make_date(CAST(isoyear(\(d)) AS INTEGER), 1, 4))"
}

/// DATEPART: the part as an integer. Week 1 is the week that holds January 1st, and weekday 1 is
/// the first day of the week, both by the week start.
func datePartSql(_ part: DatePartWord, _ d: String, _ weekStart: WeekStart) -> String {
    switch part {
    case .year, .quarter, .month, .day, .hour, .minute, .second:
        return "date_part('\(part.rawValue)', \(d))"
    case .dayofyear:
        return "dayofyear(\(d))"
    case .weekday:
        return "(\(dayOfWeek(d, weekStart)) + 1)"
    case .week:
        let januaryFirst = "date_trunc('year', \(d))"
        return "((dayofyear(\(d)) - 1 + \(dayOfWeek(januaryFirst, weekStart))) // 7 + 1)"
    case .isoYear:
        return "isoyear(\(d))"
    case .isoQuarter:
        return isoQuarter(d)
    case .isoWeek:
        return "weekofyear(\(d))"
    case .isoWeekday:
        return "isodow(\(d))"
    }
}

/// DATENAME: month and weekday by name, every other part as its number in text
func dateNameSql(_ part: DatePartWord, _ d: String, _ weekStart: WeekStart) -> String {
    if part == .month { return "monthname(\(d))" }
    if part == .weekday || part == .isoWeekday { return "dayname(\(d))" }
    return "CAST(\(datePartSql(part, d, weekStart)) AS VARCHAR)"
}

/// DATETRUNC: the start of the part that holds d. A date stays a DATE.
func dateTruncSql(_ part: DatePartWord, _ d: String, _ type: DateType, _ weekStart: WeekStart)
    -> String
{
    let sql: String
    switch part {
    case .year, .quarter, .month, .day, .hour, .minute, .second:
        sql = "date_trunc('\(part.rawValue)', \(d))"
    case .dayofyear, .weekday, .isoWeekday:
        sql = "date_trunc('day', \(d))"
    case .week:
        sql = weekStartOf(d, weekStart)
    case .isoWeek:
        sql = weekStartOf(d, .monday)
    case .isoYear:
        sql = isoYearStart(d)
    case .isoQuarter:
        sql = "(\(isoYearStart(d)) + to_days(CAST((\(isoQuarter(d)) - 1) * 91 AS INTEGER)))"
    }
    return type == .date ? "CAST(\(sql) AS DATE)" : sql
}

/// DATEADD: n whole parts later. Month ends clamp (Jan 31 + 1 month = Feb 29 in 2024). An
/// out-of-range result is NULL instead of failing the whole query (`guardSql`).
func dateAddSql(_ part: DatePartWord, _ n: String, _ d: String, _ type: DateType, _ level: Level)
    -> String
{
    let interval: String
    switch part {
    case .year, .isoYear: interval = "to_years(\(n))"
    case .quarter, .isoQuarter: interval = "to_months(\(n) * 3)"
    case .month: interval = "to_months(\(n))"
    case .week, .isoWeek: interval = "to_days(\(n) * 7)"
    case .day, .dayofyear, .weekday, .isoWeekday: interval = "to_days(\(n))"
    case .hour: interval = "to_hours(\(n))"
    case .minute: interval = "to_minutes(\(n))"
    case .second: interval = "to_seconds(\(n))"
    }
    let sql = guardSql("\(d) + \(interval)", level)
    return type == .date ? "CAST(\(sql) AS DATE)" : sql
}

/// DATEDIFF counts the part boundaries between start and end, not elapsed time:
/// `DATEDIFF('year', #2023-12-31#, #2024-01-01#) = 1`. DuckDB's `date_diff` does that for most
/// parts, but not for weeks, so weeks compare the starts of both weeks instead.
func dateDiffSql(_ part: DatePartWord, _ start: String, _ end: String, _ weekStart: WeekStart)
    -> String
{
    switch part {
    case .year, .quarter, .month, .day, .hour, .minute, .second:
        return "date_diff('\(part.rawValue)', \(start), \(end))"
    case .dayofyear, .weekday, .isoWeekday:
        return "date_diff('day', \(start), \(end))"
    case .week, .isoWeek:
        let ws: WeekStart = part == .week ? weekStart : .monday
        return
            "(date_diff('day', \(weekStartOf(start, ws)), \(weekStartOf(end, ws))) // 7)"
    case .isoYear:
        return "(isoyear(\(end)) - isoyear(\(start)))"
    case .isoQuarter:
        func index(_ d: String) -> String { "(isoyear(\(d)) * 4 + \(isoQuarter(d)))" }
        return "(\(index(end)) - \(index(start)))"
    }
}

/// d plus a number of days, which may be fractional (Tableau's date + number)
func addDaysSql(_ d: String, _ days: String, _ type: DateType, wholeDays: Bool, _ level: Level)
    -> String
{
    if type == .date && wholeDays { return "(\(d) + CAST(\(days) AS INTEGER))" }
    let micros = "to_microseconds(CAST(round(\(days) * 86400000000) AS BIGINT))"
    let sql = guardSql("CAST(\(d) AS TIMESTAMP) + \(micros)", level)
    return type == .date ? "CAST(\(sql) AS DATE)" : sql
}

/// DATEPARSE formats are ICU patterns (`dd.MM.yyyy`); DuckDB's strptime wants `%d.%m.%Y`. Text in
/// single quotes is literal, `''` is a quote.
private let icuTokens: [String: String] = [
    "yyyy": "%Y", "yyy": "%Y", "yy": "%y", "y": "%Y", "MMMM": "%B", "MMM": "%b", "MM": "%m",
    "M": "%-m", "dd": "%d", "d": "%-d", "HH": "%H", "H": "%-H", "hh": "%I", "h": "%-I",
    "mm": "%M", "m": "%-M", "ss": "%S", "s": "%-S", "SSS": "%g", "SSSSSS": "%f", "a": "%p",
    "EEEE": "%A", "EEE": "%a", "EE": "%a", "E": "%a",
]

func strptimeFormat(_ icu: JSString) throws -> String {
    let text = icu.units
    var out: [UInt16] = []
    var i = 0
    func isLetter(_ unit: UInt16) -> Bool {
        (unit >= 0x41 && unit <= 0x5A) || (unit >= 0x61 && unit <= 0x7A)
    }
    while i < text.count {
        let char = text[i]
        if char == 0x27 {
            // '' is a quote; otherwise everything up to the next quote is literal
            if i + 1 < text.count && text[i + 1] == 0x27 {
                out.append(0x27)
                i += 2
                continue
            }
            guard let close = text[(i + 1)...].firstIndex(of: 0x27) else {
                throw CalcSqlError("The date format has an unclosed quote")
            }
            for unit in text[(i + 1)..<close] {
                out.append(unit)
                if unit == 0x25 { out.append(0x25) }
            }
            i = close + 1
            continue
        }
        if isLetter(char) {
            var end = i
            while end < text.count && text[end] == char { end += 1 }
            let token = JSString(units: Array(text[i..<end])).string
            guard let mapped = icuTokens[token] else {
                throw CalcSqlError("The date format symbol \"\(token)\" isn't supported")
            }
            out.append(contentsOf: mapped.utf16)
            i = end
            continue
        }
        out.append(char)
        if char == 0x25 { out.append(0x25) }
        i += 1
    }
    return JSString(units: out).string
}
