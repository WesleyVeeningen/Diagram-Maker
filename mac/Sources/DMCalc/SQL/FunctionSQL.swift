import DMCore
import DMSpec
import Foundation

// SQL for every function in the catalog except table calcs (port of src/calc/sql/functions.ts).
// Tableau semantics win over DuckDB defaults (architecture.md §7.2, risk R8):
// - a function that would fail on one bad value (SQRT(-1), MAKEDATE(2024, 2, 30), CHAR of a
//   surrogate) gives NULL instead, so one row can't fail the whole view. Math functions check
//   their input; the rest go through `try()`, which DuckDB only allows without aggregates inside,
//   so an aggregate-level call does without it (`guardSql`)
// - whole-number arguments are truncated toward zero, not rounded like DuckDB's CAST does
// - MIN(a, b) and MAX(a, b) are NULL when either side is NULL (DuckDB's `least` skips NULLs)

/// One compiled argument of a call
struct SqlArg {
    var sql: String
    var type: CalcType
    var level: Level
    var node: Expr
}

struct CallContext {
    var name: String
    var nameSpan: Span
    var node: Expr
    var args: [SqlArg]
    /// The type and level the checker gave the call
    var returns: CalcType
    var level: Level
    var weekStart: WeekStart

    func arg(_ index: Int) -> SqlArg? { index < args.count ? args[index] : nil }
}

/// An error tied to part of the formula, so the editor can underline it
private func fail(_ message: String, _ node: Expr) -> CalcSqlError {
    CalcSqlError(message, at: node.span)
}

/// Tableau's day zero, for INT(date), FLOAT(date), DATE(number) and MAKETIME
private let dayZero = "DATE '1899-12-30'"

private func isWhole(_ arg: SqlArg) -> Bool { arg.type == .integer }

private enum IntegerType: String {
    case bigint = "BIGINT"
    case integer = "INTEGER"
}

/// A number argument as a whole number, truncated toward zero. TRY_CAST, because a huge double
/// would make the cast fail the query.
private func whole(_ arg: SqlArg, _ type: IntegerType = .bigint) -> String {
    if isWhole(arg) { return type == .bigint ? arg.sql : "TRY_CAST(\(arg.sql) AS INTEGER)" }
    return "TRY_CAST(trunc(\(arg.sql)) AS \(type.rawValue))"
}

private func dateType(_ arg: SqlArg) -> DateType {
    arg.type == .datetime ? .datetime : .date
}

/// NaN (POWER(-8, 1/3)) is NULL, like every other undefined result
private func notNaN(_ sql: String) -> String {
    "nullif(\(sql), CAST('NaN' AS DOUBLE))"
}

private func call(_ name: String, _ args: SqlArg...) -> String {
    "\(name)(\(args.map(\.sql).joined(separator: ", ")))"
}

/// A date part has to be written as text in the formula, because it changes the SQL
private func datePartWord(_ arg: SqlArg) throws -> DatePartWord {
    guard case .string(let text) = arg.node.kind else {
        throw fail("The date part must be written as text, like 'month'.", arg.node)
    }
    let word = lowercased(text).string
    guard datePartWords.contains(word), let part = DatePartWord(rawValue: word) else {
        throw fail("Unknown date part '\(text.string)'.", arg.node)
    }
    return part
}

private func weekStartArg(_ arg: SqlArg?, _ fallback: WeekStart) throws -> WeekStart {
    guard let arg else { return fallback }
    if case .string(let text) = arg.node.kind,
        let word = WeekStart(rawValue: lowercased(text).string)
    {
        return word
    }
    throw fail("The week start must be 'sunday' or 'monday'.", arg.node)
}

// MARK: - Regular expressions

private func containsLookaround(_ text: [UInt16]) -> Bool {
    // /\(\?<?[=!]/
    func isAssertion(_ unit: UInt16) -> Bool { unit == 0x3D || unit == 0x21 }
    for i in text.indices where text[i] == 0x28 {
        let j = i + 2
        guard j < text.count, text[i + 1] == 0x3F else { continue }
        if isAssertion(text[j]) { return true }
        if text[j] == 0x3C, j + 1 < text.count, isAssertion(text[j + 1]) { return true }
    }
    return false
}

private func containsBackreference(_ text: [UInt16]) -> Bool {
    // /\\[1-9]/
    for i in text.indices.dropLast() where text[i] == 0x5C {
        if text[i + 1] >= 0x31 && text[i + 1] <= 0x39 { return true }
    }
    return false
}

/// How many capture groups a pattern has, or nil when it is not a pattern JavaScript's `u` mode
/// accepts. ICU (NSRegularExpression) reads nearly the same language; the one difference that
/// matters is inline flags like `(?i)`, which the web rejects, so they are rejected here too.
func regexGroupCount(_ pattern: [UInt16]) -> Int? {
    var inClass = false
    var i = 0
    while i < pattern.count {
        let unit = pattern[i]
        if unit == 0x5C {
            i += 2
            continue
        }
        if inClass {
            if unit == 0x5D { inClass = false }
        } else if unit == 0x5B {
            inClass = true
        } else if unit == 0x28, i + 1 < pattern.count, pattern[i + 1] == 0x3F {
            // (?: non-capturing, (?<name> named group; (?i) (?s: and the rest are not JS
            let kind = i + 2 < pattern.count ? pattern[i + 2] : 0
            if kind != 0x3A && kind != 0x3C { return nil }
        }
        i += 1
    }
    if inClass { return nil }
    guard
        let regex = try? NSRegularExpression(
            pattern: JSString(units: pattern).string, options: [])
    else { return nil }
    return regex.numberOfCaptureGroups
}

/// DuckDB reads patterns with RE2. A literal pattern is checked here, so a typo underlines the
/// pattern instead of failing the query. RE2 has no lookaround and no backreferences.
private func literalPattern(_ arg: SqlArg) throws -> JSString? {
    guard case .string(let pattern) = arg.node.kind else { return nil }
    if containsLookaround(pattern.units) {
        throw fail("Lookahead and lookbehind are not supported in patterns.", arg.node)
    }
    if containsBackreference(pattern.units) {
        throw fail("Backreferences are not supported in patterns.", arg.node)
    }
    if regexGroupCount(pattern.units) == nil {
        throw fail("\"\(pattern.string)\" is not a valid pattern.", arg.node)
    }
    return pattern
}

/// A pattern that isn't a literal can only fail per row, so `try()` turns that into NULL
private func regexp(_ sql: String, _ pattern: SqlArg) -> String {
    if case .string = pattern.node.kind { return sql }
    return guardSql(sql, pattern.level)
}

private func regexpExtract(_ s: SqlArg, _ pattern: SqlArg, _ group: Int, _ groupNode: Expr) throws
    -> String
{
    if let literal = try literalPattern(pattern), (regexGroupCount(literal.units) ?? 0) < group {
        if group == 1 {
            throw fail(
                "The pattern needs a group in parentheses to extract, like (\\d+).", pattern.node)
        }
        throw fail("The pattern has fewer than \(group) groups.", groupNode)
    }
    // No match is NULL, not the empty string DuckDB gives
    return regexp(
        "CASE WHEN regexp_matches(\(s.sql), \(pattern.sql)) THEN regexp_extract(\(s.sql), \(pattern.sql), \(group)) END",
        pattern)
}

private func pairwise(_ name: String, _ a: SqlArg, _ b: SqlArg) -> String {
    "CASE WHEN \(a.sql) IS NULL OR \(b.sql) IS NULL THEN NULL ELSE \(call(name, a, b)) END"
}

private func daysSinceZero(_ sql: String) -> String {
    "((epoch(CAST(\(sql) AS TIMESTAMP)) - epoch(TIMESTAMP '1899-12-30')) / 86400)"
}

// MARK: - The table

func callSql(_ c: CallContext) throws -> String {
    let args = c.args
    // The checker has already refused a wrong argument count; this keeps a caller that skipped it
    // from trapping on an index
    guard
        findFunction(upperCased: c.name)?.signatures.contains(where: {
            $0.argumentRange.contains(args.count)
        }) == true
    else {
        throw CalcSqlError("\(c.name) is not supported yet.", at: c.nameSpan)
    }

    switch c.name {
    // Number
    case "ABS": return call("abs", args[0])
    case "ACOS":
        return "CASE WHEN \(args[0].sql) BETWEEN -1 AND 1 THEN \(call("acos", args[0])) END"
    case "ASIN":
        return "CASE WHEN \(args[0].sql) BETWEEN -1 AND 1 THEN \(call("asin", args[0])) END"
    case "ATAN": return call("atan", args[0])
    case "ATAN2": return call("atan2", args[0], args[1])
    case "CEILING":
        return isWhole(args[0]) ? args[0].sql : "TRY_CAST(ceil(\(args[0].sql)) AS BIGINT)"
    case "COS": return call("cos", args[0])
    // DuckDB's cot() fails at 0; 1 / tan is NULL there instead
    case "COT": return "(1 / NULLIF(\(call("tan", args[0])), 0))"
    case "DEGREES": return call("degrees", args[0])
    // Whole part of the quotient, toward zero. DuckDB's // on integers truncates too.
    case "DIV":
        let (a, b) = (args[0], args[1])
        return isWhole(a) && isWhole(b)
            ? "(\(a.sql) // NULLIF(\(b.sql), 0))"
            : "TRY_CAST(trunc(\(a.sql) / NULLIF(\(b.sql), 0)) AS BIGINT)"
    case "EXP": return call("exp", args[0])
    case "FLOOR":
        return isWhole(args[0]) ? args[0].sql : "TRY_CAST(floor(\(args[0].sql)) AS BIGINT)"
    case "LN": return "CASE WHEN \(args[0].sql) > 0 THEN \(call("ln", args[0])) END"
    case "LOG":
        let x = args[0]
        if let base = c.arg(1) {
            return
                "CASE WHEN \(x.sql) > 0 AND \(base.sql) > 0 THEN ln(\(x.sql)) / NULLIF(ln(\(base.sql)), 0) END"
        }
        return "CASE WHEN \(x.sql) > 0 THEN \(call("log10", x)) END"
    case "PI": return "pi()"
    case "POWER": return notNaN(call("power", args[0], args[1]))
    case "RADIANS": return call("radians", args[0])
    // Half away from zero, like Tableau. DuckDB's round does the same.
    case "ROUND":
        if let decimals = c.arg(1) {
            return "round(\(args[0].sql), \(whole(decimals, .integer)))"
        }
        return "round(\(args[0].sql))"
    case "SIGN": return "CAST(\(call("sign", args[0])) AS INTEGER)"
    case "SQRT": return "CASE WHEN \(args[0].sql) >= 0 THEN \(call("sqrt", args[0])) END"
    case "SIN": return call("sin", args[0])
    case "SQUARE":
        let x = args[0]
        return isWhole(x) ? "(CAST(\(x.sql) AS BIGINT) * \(x.sql))" : "(\(x.sql) * \(x.sql))"
    case "TAN": return call("tan", args[0])
    case "ZN": return "coalesce(\(args[0].sql), 0)"

    // String
    case "ASCII": return call("ascii", args[0])
    // A Unicode scalar value: not 0, not a surrogate
    case "CHAR":
        let n = whole(args[0], .integer)
        return
            "CASE WHEN \(n) BETWEEN 1 AND 1114111 AND \(n) NOT BETWEEN 55296 AND 57343 THEN chr(\(n)) END"
    case "CONTAINS": return call("contains", args[0], args[1])
    case "ENDSWITH": return call("ends_with", args[0], args[1])
    case "STARTSWITH": return call("starts_with", args[0], args[1])
    // 1-based position, 0 when not found. With a start, the search begins there but the
    // position still counts from the start of the string.
    case "FIND":
        let (s, sub) = (args[0], args[1])
        guard let start = c.arg(2) else { return call("instr", s, sub) }
        let from = "greatest(\(whole(start)), 1)"
        let found = "instr(substring(\(s.sql), \(from)), \(sub.sql))"
        return "CASE WHEN \(found) = 0 THEN 0 ELSE \(found) + \(from) - 1 END"
    // Position of the nth occurrence: the length of the first n pieces joined back up, + 1
    case "FINDNTH":
        let (s, sub) = (args[0], args[1])
        let n = whole(args[2])
        let pieces = "string_split(\(s.sql), \(sub.sql))"
        return
            "CASE WHEN \(s.sql) IS NULL OR \(sub.sql) IS NULL OR \(n) IS NULL THEN NULL "
            + "WHEN \(n) < 1 OR \(sub.sql) = '' OR len(\(pieces)) <= \(n) THEN 0 "
            + "ELSE length(array_to_string(\(pieces)[1:\(n)], \(sub.sql))) + 1 END"
    case "LEFT": return "left(\(args[0].sql), greatest(\(whole(args[1])), 0))"
    case "LEN": return call("length", args[0])
    case "LOWER": return call("lower", args[0])
    case "LTRIM": return call("ltrim", args[0])
    case "MID":
        let from = "greatest(\(whole(args[1])), 1)"
        guard let length = c.arg(2) else { return "substring(\(args[0].sql), \(from))" }
        return "substring(\(args[0].sql), \(from), greatest(\(whole(length)), 0))"
    // Upper case after anything that isn't a letter or digit, lower case elsewhere
    case "PROPER":
        let s = args[0]
        let i = "__calc_i"
        func char(_ at: String) -> String { "substring(\(s.sql), \(at), 1)" }
        let startsWord = "\(i) = 1 OR NOT regexp_matches(\(char("\(i) - 1")), '[\\pL\\pN]')"
        let each =
            "CASE WHEN \(startsWord) THEN upper(\(char(i))) ELSE lower(\(char(i))) END"
        return
            "CASE WHEN \(s.sql) IS NULL THEN NULL ELSE "
            + "array_to_string(list_transform(range(1, length(\(s.sql)) + 1), lambda \(i): \(each)), '') END"
    case "REPLACE": return call("replace", args[0], args[1], args[2])
    case "RIGHT": return "right(\(args[0].sql), greatest(\(whole(args[1])), 0))"
    case "RTRIM": return call("rtrim", args[0])
    case "SPACE": return guardSql("repeat(' ', greatest(\(whole(args[0])), 0))", c.level)
    // DuckDB's split_part already counts negative tokens from the end and gives '' when the
    // token is out of range
    case "SPLIT": return "split_part(\(args[0].sql), \(args[1].sql), \(whole(args[2])))"
    case "TRIM": return call("trim", args[0])
    case "UPPER": return call("upper", args[0])
    case "REGEXP_EXTRACT":
        return try regexpExtract(args[0], args[1], 1, c.node)
    case "REGEXP_EXTRACT_NTH":
        let node = args[2].node
        guard case .number(let value, let isInteger) = node.kind, isInteger, value >= 0 else {
            throw fail("The group number must be a whole number, like 2.", node)
        }
        return try regexpExtract(args[0], args[1], Int(value), node)
    case "REGEXP_MATCH":
        _ = try literalPattern(args[1])
        return regexp(call("regexp_matches", args[0], args[1]), args[1])
    case "REGEXP_REPLACE":
        _ = try literalPattern(args[1])
        return regexp(
            "regexp_replace(\(args[0].sql), \(args[1].sql), \(args[2].sql), 'g')", args[1])

    // Date
    case "DATEADD":
        return dateAddSql(
            try datePartWord(args[0]), whole(args[1], .integer), args[2].sql, dateType(args[2]),
            c.level)
    case "DATEDIFF":
        let (start, end) = (args[1], args[2])
        // Mixed date and datetime: compare both as timestamps
        let mixed = dateType(start) != dateType(end)
        func read(_ arg: SqlArg) -> String { mixed ? "CAST(\(arg.sql) AS TIMESTAMP)" : arg.sql }
        return dateDiffSql(
            try datePartWord(args[0]), read(start), read(end),
            try weekStartArg(c.arg(3), c.weekStart))
    case "DATENAME":
        return dateNameSql(
            try datePartWord(args[0]), args[1].sql, try weekStartArg(c.arg(2), c.weekStart))
    case "DATEPARSE":
        let format = args[0]
        guard case .string(let icu) = format.node.kind else {
            throw fail(
                "The date format must be written as text, like 'dd.MM.yyyy'.", format.node)
        }
        let pattern: String
        do {
            pattern = try strptimeFormat(icu)
        } catch let error as CalcSqlError {
            throw fail(error.message, format.node)
        }
        return "try_strptime(\(args[1].sql), \(try stringLiteral(pattern)))"
    case "DATEPART":
        return datePartSql(
            try datePartWord(args[0]), args[1].sql, try weekStartArg(c.arg(2), c.weekStart))
    case "DATETRUNC":
        return dateTruncSql(
            try datePartWord(args[0]), args[1].sql, dateType(args[1]),
            try weekStartArg(c.arg(2), c.weekStart))
    case "DAY": return datePartSql(.day, args[0].sql, c.weekStart)
    case "ISDATE":
        let s = args[0]
        return
            "CASE WHEN \(s.sql) IS NULL THEN NULL ELSE TRY_CAST(\(s.sql) AS DATE) IS NOT NULL END"
    case "MAKEDATE":
        return guardSql(
            "make_date(\(whole(args[0])), \(whole(args[1])), \(whole(args[2])))", c.level)
    // The date of the first argument at the time of day of the second
    case "MAKEDATETIME":
        let t = "CAST(\(args[1].sql) AS TIMESTAMP)"
        return
            "(CAST(CAST(\(args[0].sql) AS DATE) AS TIMESTAMP) + (\(t) - date_trunc('day', \(t))))"
    // A time is a datetime on Tableau's day zero
    case "MAKETIME":
        return guardSql(
            "make_timestamp(1899, 12, 30, \(whole(args[0])), \(whole(args[1])), CAST(\(args[2].sql) AS DOUBLE))",
            c.level)
    case "MONTH": return datePartSql(.month, args[0].sql, c.weekStart)
    // get_current_timestamp() is UTC and works without the ICU extension, unlike now()
    case "NOW": return "CAST(get_current_timestamp() AS TIMESTAMP)"
    case "QUARTER": return datePartSql(.quarter, args[0].sql, c.weekStart)
    case "TODAY": return "CAST(CAST(get_current_timestamp() AS TIMESTAMP) AS DATE)"
    case "WEEK": return datePartSql(.week, args[0].sql, c.weekStart)
    case "YEAR": return datePartSql(.year, args[0].sql, c.weekStart)
    case "ISOYEAR": return datePartSql(.isoYear, args[0].sql, c.weekStart)
    case "ISOQUARTER": return datePartSql(.isoQuarter, args[0].sql, c.weekStart)
    case "ISOWEEK": return datePartSql(.isoWeek, args[0].sql, c.weekStart)
    case "ISOWEEKDAY": return datePartSql(.isoWeekday, args[0].sql, c.weekStart)

    // Type conversion. Dates count days from Tableau's day zero, 1899-12-30.
    case "STR": return "CAST(\(args[0].sql) AS VARCHAR)"
    case "INT":
        let x = args[0]
        switch x.type {
        case .integer: return x.sql
        case .float: return "TRY_CAST(trunc(\(x.sql)) AS BIGINT)"
        case .boolean: return "CAST(\(x.sql) AS BIGINT)"
        case .date: return "date_diff('day', \(dayZero), \(x.sql))"
        case .datetime: return "TRY_CAST(trunc(\(daysSinceZero(x.sql))) AS BIGINT)"
        default: return "TRY_CAST(trunc(TRY_CAST(\(x.sql) AS DOUBLE)) AS BIGINT)"
        }
    case "FLOAT":
        let x = args[0]
        switch x.type {
        case .integer, .float, .boolean: return "CAST(\(x.sql) AS DOUBLE)"
        case .date, .datetime: return daysSinceZero(x.sql)
        default: return "TRY_CAST(\(x.sql) AS DOUBLE)"
        }
    case "DATE":
        let x = args[0]
        switch x.type {
        case .integer, .float:
            return guardSql("\(dayZero) + CAST(floor(\(x.sql)) AS INTEGER)", x.level)
        case .date: return x.sql
        case .datetime: return "CAST(\(x.sql) AS DATE)"
        case .boolean: return "CAST(NULL AS DATE)"
        default: return "TRY_CAST(\(x.sql) AS DATE)"
        }
    case "DATETIME":
        let x = args[0]
        switch x.type {
        case .integer, .float:
            return addDaysSql("TIMESTAMP '1899-12-30'", x.sql, .datetime, wholeDays: false, c.level)
        case .date, .datetime: return "CAST(\(x.sql) AS TIMESTAMP)"
        case .boolean: return "CAST(NULL AS TIMESTAMP)"
        default: return "TRY_CAST(\(x.sql) AS TIMESTAMP)"
        }

    // Logical. IIF gives `unknown` (or NULL) when the test is NULL.
    case "IIF":
        let unknown = c.arg(3).map { " ELSE \($0.sql)" } ?? ""
        return
            "CASE WHEN \(args[0].sql) THEN \(args[1].sql) WHEN NOT \(args[0].sql) THEN \(args[2].sql)\(unknown) END"
    case "IFNULL": return call("coalesce", args[0], args[1])
    case "ISNULL": return "(\(args[0].sql) IS NULL)"

    // Aggregates. Every one skips NULLs, and is NULL over only NULLs. MIN and MAX of two values
    // are row-level, and NULL when either is.
    case "MIN":
        if let b = c.arg(1) { return pairwise("least", args[0], b) }
        return call("MIN", args[0])
    case "MAX":
        if let b = c.arg(1) { return pairwise("greatest", args[0], b) }
        return call("MAX", args[0])
    // DuckDB sums integers into a HUGEINT, which Arrow hands over as a decimal
    case "SUM":
        return c.returns == .integer ? "CAST(SUM(\(args[0].sql)) AS BIGINT)" : call("SUM", args[0])
    case "AVG": return call("AVG", args[0])
    case "COUNT": return call("COUNT", args[0])
    case "COUNTD": return "COUNT(DISTINCT \(args[0].sql))"
    // The single value, or NULL when the mark has several (shown as * by the renderer)
    case "ATTR":
        let x = args[0].sql
        return "CASE WHEN MIN(\(x)) IS NOT DISTINCT FROM MAX(\(x)) THEN MIN(\(x)) END"
    case "MEDIAN": return call("MEDIAN", args[0])
    case "PERCENTILE":
        let (x, p) = (args[0], args[1])
        if p.level != .constant {
            throw fail("The percentile must be a constant, like 0.9.", p.node)
        }
        if case .number(let value, _) = p.node.kind, value < 0 || value > 1 {
            throw fail("The percentile must be between 0 and 1.", p.node)
        }
        return "quantile_cont(\(x.sql), \(p.sql))"
    case "STDEV": return call("stddev_samp", args[0])
    case "STDEVP": return call("stddev_pop", args[0])
    case "VAR": return call("var_samp", args[0])
    case "VARP": return call("var_pop", args[0])
    case "CORR": return call("corr", args[0], args[1])
    case "COVAR": return call("covar_samp", args[0], args[1])
    case "COVARP": return call("covar_pop", args[0], args[1])

    default:
        throw CalcSqlError("\(c.name) is not supported yet.", at: c.nameSpan)
    }
}
