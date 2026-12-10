import DMCore
import DMSpec

// One filter condition as a SQL predicate on an expression (port of
// src/compiler/filters/predicates.ts). Every value goes through `literal`, never pasted in
// (architecture.md risk R7).

/// What a filter reads while it is placed
struct FilterEnv {
    var dataSource: DataSource
    var options: CompileOptions
    var report: Report
}

/// A SQL expression and the type of the values it gives
struct Expression {
    var sql: String
    var dataType: DataType
}

/// Runs one filter's placement. A bad literal (a crafted date, say) becomes a diagnostic.
func guarded(_ report: Report, _ path: JSONPath, _ place: () throws -> Void) {
    do {
        try place()
    } catch let error as SqlError {
        report.error(path, error.message)
    } catch {
        report.error(path, "\(error)")
    }
}

/// A field's row value, cut by a date option (YEAR(Order Date), MONTH truncation, ...)
func fieldExpression(_ fieldId: Id, _ date: DateOption?, _ env: FilterEnv, _ path: JSONPath)
    -> Expression?
{
    guard let field = findField(env.dataSource, fieldId) else {
        env.report.error(path, "Field \"\(fieldId.string)\" doesn't exist")
        return nil
    }
    guard
        let sql = fieldSql(
            field, env.dataSource, path: path, report: env.report,
            parameters: env.options.parameters)
    else { return nil }
    return withDate(
        Expression(sql: sql, dataType: field.dataType), date, weekStart: env.dataSource.weekStart)
}

func withDate(_ expression: Expression, _ date: DateOption?, weekStart: WeekStart) -> Expression {
    guard let date, isDateType(expression.dataType) else { return expression }
    switch date {
    case .exact:
        return expression
    case .part(let part):
        return Expression(
            sql: datePartSql(part, expression.sql, weekStart: weekStart), dataType: .integer)
    case .trunc(let level):
        return Expression(
            sql: dateTruncSql(
                level, expression.sql, dataType: expression.dataType, weekStart: weekStart),
            dataType: expression.dataType)
    }
}

/// The current value of the parameter a reference points at
func parameterValue(_ reference: ParameterRef, _ env: FilterEnv, _ path: JSONPath) -> Scalar? {
    guard let parameter = env.options.parameters.first(where: { $0.id == reference.parameter })
    else {
        env.report.error(path, "Parameter \"\(reference.parameter.string)\" has no value")
        return nil
    }
    return parameter.value
}

private func resolve(_ bound: RangeBound, _ env: FilterEnv, _ path: JSONPath) -> Scalar? {
    switch bound {
    case .number(let value): .number(value)
    case .text(let text): .string(text)
    case .parameter(let reference): parameterValue(reference, env, path)
    }
}

func resolve(_ value: ParameterOr<Double>, _ env: FilterEnv, _ path: JSONPath) -> Scalar? {
    switch value {
    case .value(let number): .number(number)
    case .parameter(let reference): parameterValue(reference, env, path)
    }
}

func resolve(_ value: ParameterOr<Int>, _ env: FilterEnv, _ path: JSONPath) -> Scalar? {
    switch value {
    case .value(let number): .number(Double(number))
    case .parameter(let reference): parameterValue(reference, env, path)
    }
}

/// A scalar as JavaScript prints it, for a message
func scalarText(_ value: Scalar) -> String {
    switch value {
    case .null: "null"
    case .bool(let flag): flag ? "true" : "false"
    case .number(let number): jsString(number)
    case .string(let text): text.string
    }
}

/// A value as a literal of the expression's type. A plain date compared with a datetime becomes
/// midnight.
private func typedLiteral(_ value: Scalar, _ dataType: DataType) throws -> String {
    if dataType == .datetime, case .string(let text) = value, text.units.count == 10 {
        return try literal(.string(JSString("\(text.string)T00:00:00")), dataType: dataType)
    }
    return try literal(value, dataType: dataType)
}

/// TRUE or FALSE, never NULL, so NOT flips it (an excluded list keeps nulls)
private func orFalse(_ predicate: String) -> String {
    "COALESCE(\(predicate), FALSE)"
}

/// What a relative date filter keeps, as ISO bounds
func relativeBounds(
    _ condition: RelativeDateCondition, _ dataType: DataType, _ env: FilterEnv, _ path: JSONPath
) -> (start: String, end: String, withTime: Bool)? {
    let anchorValue: Scalar
    switch condition.anchor {
    case nil:
        guard let now = env.options.now else {
            env.report.error(path, "Relative dates need today's date (CompileOptions.now)")
            return nil
        }
        anchorValue = .string(JSString(now))
    case .text(let text)?:
        anchorValue = .string(text)
    case .parameter(let reference)?:
        guard let value = parameterValue(reference, env, path) else { return nil }
        anchorValue = value
    }
    guard case .string(let text) = anchorValue, let anchor = Moment(iso: text.string) else {
        env.report.error(path, "\"\(scalarText(anchorValue))\" is not a date")
        return nil
    }
    let needsN = condition.mode == .lastN || condition.mode == .nextN
    if needsN && condition.n == nil {
        env.report.error(
            path, "\"\(condition.mode.rawValue)\" needs a number of \(condition.unit.rawValue)s")
        return nil
    }

    let range = relativeDateRange(
        unit: condition.unit, mode: condition.mode, n: condition.n ?? 1, anchor: anchor,
        weekStart: env.dataSource.weekStart)
    let withTime = dataType == .datetime || isSubDay(condition.unit)
    return (range.start.iso(withTime: withTime), range.end.iso(withTime: withTime), withTime)
}

/// A condition that works on single values (list, range, special, wildcard, relative date) as a
/// predicate on `expression`. Top N, compare, tuples and formulas are placed by Place.swift.
func valueConditionSql(
    _ expression: Expression, _ condition: FilterCondition, _ env: FilterEnv, _ path: JSONPath
) throws -> String? {
    let sql = expression.sql
    let dataType = expression.dataType
    switch condition {
    // Null is a normal member, so "keep null" is just null in the list
    case .list(let list):
        let members = list.values.filter { $0 != .null }
        var parts: [String] = []
        if !members.isEmpty {
            let values = try members.map { try typedLiteral($0, dataType) }
            parts.append("\(sql) IN (\(values.joined(separator: ", ")))")
        }
        if members.count < list.values.count { parts.append("\(sql) IS NULL") }
        let keep = parts.isEmpty ? "FALSE" : parts.joined(separator: " OR ")
        return list.exclude ? "NOT \(orFalse(keep))" : keep

    // Inclusive on both ends. No bounds keeps every non-null value.
    case .range(let range):
        var parts: [String] = []
        for (bound, op) in [(range.min, ">="), (range.max, "<=")] {
            guard let bound else { continue }
            guard let value = resolve(bound, env, path) else { return nil }
            parts.append("\(sql) \(op) \(try typedLiteral(value, dataType))")
        }
        let keep = parts.isEmpty ? "\(sql) IS NOT NULL" : parts.joined(separator: " AND ")
        return range.includeNull ? "(\(keep)) OR \(sql) IS NULL" : keep

    case .special(let special):
        return special.keep == .null ? "\(sql) IS NULL" : "\(sql) IS NOT NULL"

    // Case-insensitive. %, _ and \ in the pattern are matched as themselves.
    case .wildcard(let wildcard):
        if wildcard.pattern.isEmpty { return wildcard.exclude ? "FALSE" : "TRUE" }
        var escaped: [UInt16] = []
        for unit in wildcard.pattern.units {
            if unit == 0x5C || unit == 0x25 || unit == 0x5F { escaped.append(0x5C) }
            escaped.append(unit)
        }
        let percent: [UInt16] = [0x25]
        let body: [UInt16] =
            switch wildcard.mode {
            case .contains: percent + escaped + percent
            case .startsWith: escaped + percent
            case .endsWith: percent + escaped
            case .exact: escaped
            }
        let text = dataType == .string ? sql : "CAST(\(sql) AS VARCHAR)"
        let keep = "\(text) ILIKE \(try literal(.string(JSString(units: body)))) ESCAPE '\\'"
        return wildcard.exclude ? "NOT \(orFalse(keep))" : keep

    case .relativeDate(let relative):
        guard isDateType(dataType) else {
            env.report.error(path, "Relative date filters need a date field")
            return nil
        }
        guard let bounds = relativeBounds(relative, dataType, env, path) else { return nil }
        let type: DataType = bounds.withTime ? .datetime : .date
        let start = try typedLiteral(.string(JSString(bounds.start)), type)
        let end = try typedLiteral(.string(JSString(bounds.end)), type)
        let keep = "\(sql) >= \(start) AND \(sql) < \(end)"
        return relative.includeNull ? "(\(keep)) OR \(sql) IS NULL" : keep

    case .formula, .compare, .topN, .tuples:
        env.report.error(path, "A \(conditionKind(condition)) condition can't be used here")
        return nil
    }
}

func conditionKind(_ condition: FilterCondition) -> String {
    switch condition {
    case .list: "list"
    case .range: "range"
    case .special: "special"
    case .wildcard: "wildcard"
    case .relativeDate: "relativeDate"
    case .formula: "formula"
    case .compare: "compare"
    case .topN: "topN"
    case .tuples: "tuples"
    }
}
