import DMCore
import DMSpec

// Puts every filter in its step of the order of operations (architecture.md §6,
// docs/recon/filters-analytics.md §1; port of src/compiler/filters/place.ts):
//
//   2 data source filters  → WHERE in dsf
//   3 context filters      → WHERE in ctx (a Top N in context: a subquery over dsf)
//   4 Top N / conditions   → a CTE over ctx with the members that pass
//   5 dimension filters    → WHERE in dimf (Top N and conditions: member of the step 4 CTE)
//   7 measure filters      → HAVING on the marks
//   9 table calc filters   → a post step that hides marks in assemble
//
// A formula condition is row level (a WHERE predicate) or aggregate (members picked at step 4,
// or HAVING on a measure filter), by the level of the formula (Formula.swift).

private func envOf(_ context: StageContext) -> FilterEnv {
    FilterEnv(dataSource: context.dataSource, options: context.options, report: context.report)
}

/// The conditions that pick members by an aggregate: computed at step 4
private enum MemberCondition {
    case topN(TopN)
    case compare(CompareCondition)
    case formula(FormulaCondition)
}

/// An aggregate formula picks members, a row-level one filters rows. Checked quietly here; the
/// real placement reports any problem.
private func memberCondition(_ condition: FilterCondition, _ env: FilterEnv) -> MemberCondition? {
    switch condition {
    case .topN(let topN): return .topN(topN)
    case .compare(let compare): return .compare(compare)
    case .formula(let formula):
        let quiet = formulaSql(
            formula.formula, env.dataSource, env.options.parameters, JSONPath(), Report())
        return quiet?.level == .aggregate ? .formula(formula) : nil
    default: return nil
    }
}

private func formulaOf(_ condition: FormulaCondition, _ env: FilterEnv, _ path: JSONPath)
    -> FormulaSql?
{
    formulaSql(
        condition.formula, env.dataSource, env.options.parameters, path, env.report)
}

// MARK: - Row-level predicates (steps 1, 2, 3 and 5)

private func tuplesSql(_ condition: TuplesCondition, _ env: FilterEnv, _ path: JSONPath) throws
    -> String?
{
    let expressions = condition.fields.map { fieldExpression($0.field, $0.date, env, path) }
    guard !expressions.contains(where: { $0 == nil }) else { return nil }

    let combinations = try condition.values.map { tuple in
        let parts = try expressions.enumerated().map { index, expression in
            let expression = expression!
            let value = try literal(
                index < tuple.count ? tuple[index] : .null, dataType: expression.dataType)
            return "\(expression.sql) IS NOT DISTINCT FROM \(value)"
        }
        return "(\(parts.joined(separator: " AND ")))"
    }
    let keep = combinations.isEmpty ? "FALSE" : combinations.joined(separator: " OR ")
    return condition.exclude ? "NOT (\(keep))" : keep
}

/// A filter that keeps or drops single rows. `nil` when it isn't row level (or broken).
private func rowPredicate(
    field: Id, date: DateOption?, condition: FilterCondition, _ env: FilterEnv, _ path: JSONPath
) throws -> String? {
    switch condition {
    case .tuples(let tuples):
        return try tuplesSql(tuples, env, path)
    case .formula(let formula):
        guard let result = formulaOf(formula, env, path) else { return nil }
        if result.level == .aggregate {
            env.report.error(path, "This filter only takes a row-level formula")
            return nil
        }
        return result.sql
    default:
        guard let expression = fieldExpression(field, date, env, path) else { return nil }
        return try valueConditionSql(expression, condition, env, path)
    }
}

private func sourcePredicates(
    _ filters: [SourceFilter], key: String, _ env: FilterEnv
) -> [String] {
    var predicates: [String] = []
    for (index, filter) in filters.enumerated() {
        let filterPath = path("dataSource", .key(key), .index(index))
        guarded(env.report, filterPath) {
            if let predicate = try rowPredicate(
                field: filter.field, date: filter.date,
                condition: FilterCondition(filter.condition),
                env, filterPath)
            {
                predicates.append(predicate)
            }
        }
    }
    return predicates
}

/// What the compiler tells a caller outside `compile`: the predicates, and anything wrong
public struct FilterPredicates: Sendable {
    public var predicates: [String]
    public var diagnostics: [Diagnostic]
}

/// Step 1, for DMQuery: the WHERE predicates to build the table with. Changing them means
/// loading the table again, like refreshing an extract.
public func extractFilterPredicates(_ dataSource: DataSource, options: CompileOptions = .init())
    -> FilterPredicates
{
    let report = Report()
    let env = FilterEnv(dataSource: dataSource, options: options, report: report)
    let predicates = sourcePredicates(dataSource.extractFilters, key: "extractFilters", env)
    return FilterPredicates(predicates: predicates, diagnostics: report.diagnostics)
}

/// Step 2 on its own, for queries outside the marks query (filter card domains)
public func dataSourcePredicates(_ dataSource: DataSource, options: CompileOptions = .init())
    -> FilterPredicates
{
    let report = Report()
    let env = FilterEnv(dataSource: dataSource, options: options, report: report)
    let predicates = sourcePredicates(dataSource.dataSourceFilters, key: "dataSourceFilters", env)
    return FilterPredicates(predicates: predicates, diagnostics: report.diagnostics)
}

/// The predicates as one SQL condition, for `LoadOptions.extractWhere` or a WHERE clause.
/// `nil` when there are none.
public func whereClause(_ predicates: [String]) -> String? {
    predicates.isEmpty ? nil : predicates.map { "(\($0))" }.joined(separator: " AND ")
}

/// Step 2: the same for every sheet on the data source
func placeDataSourceFilters(_ context: inout StageContext) {
    let env = envOf(context)
    context.stages.dataSourceFilters.append(
        contentsOf: sourcePredicates(
            context.dataSource.dataSourceFilters, key: "dataSourceFilters", env))
}

// MARK: - Step 4: members picked by an aggregate (Top N, compare)

/// SELECT the members of `key` that pass, over `input`
private func memberQuery(
    key: Expression, condition: MemberCondition, input: String, _ env: FilterEnv, _ path: JSONPath
) throws -> String? {
    let select = "SELECT \(key.sql) AS \"$member\"\nFROM \(input)\nGROUP BY ALL"

    // The aggregate members are ranked or compared by
    let by: Id
    let aggregation: Aggregation
    switch condition {
    case .formula(let formula):
        guard let result = formulaOf(formula, env, path) else { return nil }
        return "\(select)\nHAVING \(result.sql)"
    case .topN(let topN): (by, aggregation) = (topN.by, topN.aggregation)
    case .compare(let compare): (by, aggregation) = (compare.by, compare.aggregation)
    }
    guard let measure = fieldExpression(by, nil, env, path) else { return nil }
    guard aggregationFits(aggregation, measure.dataType) else {
        env.report.error(path, "Can't use \(aggregation.rawValue) on \"\(by.string)\"")
        return nil
    }
    let aggregate = aggregateSql(aggregation, measure.sql, dataType: measure.dataType)

    switch condition {
    case .compare(let compare):
        guard let value = resolve(compare.value, env, path) else { return nil }
        return "\(select)\nHAVING \(aggregate) \(compare.op.rawValue) \(try literal(value))"

    // Top N: ties go to the member that sorts first, so the answer is always the same
    case .formula:
        return nil
    case .topN(let topN):
        guard let n = resolve(topN.n, env, path) else { return nil }
        guard case .number(let count) = n, count == count.rounded(), count >= 0,
            count < 9_007_199_254_740_992
        else {
            env.report.error(path, "Top N needs a whole number, not \"\(scalarText(n))\"")
            return nil
        }
        let direction = topN.direction == .top ? "DESC" : "ASC"
        return
            "\(select)\nORDER BY \(aggregate) \(direction) NULLS LAST, \"$member\" ASC NULLS LAST\nLIMIT \(jsString(count))"
    }
}

/// True for rows whose `key` is one of the members. Null is a member like any other.
private func memberOf(_ key: Expression, _ members: String) -> String {
    "EXISTS (SELECT 1 FROM \(members) AS \"members\" "
        + "WHERE \"members\".\"$member\" IS NOT DISTINCT FROM \(key.sql))"
}

/// Step 4 → 5: a CTE over ctx per dimension filter with a Top N or a condition
func placeMemberFilters(_ context: inout StageContext) {
    let env = envOf(context)
    let input = relationBefore(context.stages, .fixed)

    for (index, filter) in context.sheet.filters.enumerated() {
        guard filter.stage == .dimension,
            let condition = memberCondition(filter.condition, env)
        else { continue }
        let filterPath = path("filters", .index(index))
        guarded(context.report, filterPath) {
            guard let key = fieldExpression(filter.field, filter.date, env, filterPath),
                let query = try memberQuery(
                    key: key, condition: condition, input: input, env, filterPath)
            else { return }
            let name = "filter_\(index)"
            context.stages.fixed.append(Cte(name: name, sql: query))
            context.stages.dimensionFilters.append(memberOf(key, name))
        }
    }
}

// MARK: - Steps 3, 5 and 7

/// The aggregate a measure filter compares, like SUM("sales")
private func measureExpression(
    _ filter: Filter, _ env: FilterEnv, aggregate: Bool, _ path: JSONPath
) -> Expression? {
    guard let row = fieldExpression(filter.field, filter.date, env, path) else { return nil }
    // Aggregation off: every mark is one row, so the filter is row level too
    if !aggregate { return row }

    guard let aggregation = filter.aggregation, aggregation != .agg,
        aggregationFits(aggregation, row.dataType)
    else {
        env.report.error(
            path, "Can't use \(filter.aggregation?.rawValue ?? "no aggregation") on this filter")
        return nil
    }
    return Expression(
        sql: aggregateSql(aggregation, row.sql, dataType: row.dataType),
        dataType: aggregateType(aggregation, row.dataType))
}

private func placeContextFilter(_ filter: Filter, _ context: inout StageContext, _ path: JSONPath)
    throws
{
    let env = envOf(context)

    if let condition = memberCondition(filter.condition, env) {
        // A Top N in context is computed over the data source filters' output, and the other
        // context filters apply next to it, not before it
        guard let key = fieldExpression(filter.field, filter.date, env, path) else { return }
        let input = relationBefore(context.stages, .ctx)
        if let query = try memberQuery(key: key, condition: condition, input: input, env, path) {
            context.stages.contextFilters.append(memberOf(key, "(\(query))"))
        }
        return
    }
    if let predicate = try rowPredicate(
        field: filter.field, date: filter.date, condition: filter.condition, env, path)
    {
        context.stages.contextFilters.append(predicate)
    }
}

private func placeMeasureFilter(_ filter: Filter, _ context: inout StageContext, _ path: JSONPath)
    throws
{
    let env = envOf(context)
    let aggregate = context.sheet.options.aggregateMeasures

    switch filter.condition {
    case .formula(let formula):
        if let result = formulaOf(formula, env, path) {
            if aggregate {
                context.stages.marks.having.append(result.sql)
            } else {
                context.stages.dimensionFilters.append(result.sql)
            }
        }
        return
    case .topN, .compare, .tuples:
        env.report.error(
            path, "A \(conditionKind(filter.condition)) condition runs on a dimension filter")
        return
    default:
        break
    }
    guard let expression = measureExpression(filter, env, aggregate: aggregate, path),
        let predicate = try valueConditionSql(expression, filter.condition, env, path)
    else { return }
    if aggregate {
        context.stages.marks.having.append(predicate)
    } else {
        context.stages.dimensionFilters.append(predicate)
    }
}

/// Steps 3, 5 and 7. Top N and conditions on dimension filters are placed by
/// `placeMemberFilters` (step 4), table calc filters by `placeTableCalcFilters` (step 9).
func placeSheetFilters(_ context: inout StageContext) {
    let env = envOf(context)

    for (index, filter) in context.sheet.filters.enumerated() {
        let filterPath = path("filters", .index(index))
        guarded(context.report, filterPath) {
            switch filter.stage {
            case .context:
                try placeContextFilter(filter, &context, filterPath)
            case .dimension:
                if memberCondition(filter.condition, env) != nil { return }
                if let predicate = try rowPredicate(
                    field: filter.field, date: filter.date, condition: filter.condition, env,
                    filterPath)
                {
                    context.stages.dimensionFilters.append(predicate)
                }
            case .measure:
                try placeMeasureFilter(filter, &context, filterPath)
            case .tableCalc:
                break
            }
        }
    }
}

// MARK: - Step 9

private func dateKey(_ date: DateOption?) -> String {
    switch date {
    case .part(let part): "part:\(part.rawValue)"
    case .trunc(let level): "trunc:\(level.rawValue)"
    case .exact, nil: "exact"
    }
}

/// The marks column a table calc filter reads: one the view already has, or a hidden one
private func maskColumn(
    _ filter: Filter, _ context: inout StageContext, _ env: FilterEnv, _ path: JSONPath,
    index: Int
) -> (name: String, dataType: DataType)? {
    guard let field = findField(context.dataSource, filter.field) else {
        env.report.error(path, "Field \"\(filter.field.string)\" doesn't exist")
        return nil
    }
    let aggregate = context.sheet.options.aggregateMeasures
    let aggregation: Aggregation? =
        !aggregate
        ? nil : (filter.aggregation ?? (field.role == .measure ? field.defaultAggregation : nil))

    let existing = context.columns.first { column in
        column.field == field.id && dateKey(column.date) == dateKey(filter.date)
            && column.aggregation == aggregation
            && (aggregation != nil || column.role == .dimension || !aggregate)
    }
    if let existing { return (existing.name, existing.dataType) }

    // Not in the view: aggregate it (a dimension as ATTR), so it doesn't split the marks
    guard let row = fieldExpression(field.id, filter.date, env, path) else { return nil }
    let how = aggregation ?? (aggregate ? .attr : nil)
    var sql = row.sql
    var dataType = row.dataType
    if let how {
        guard aggregationFits(how, row.dataType) else {
            env.report.error(path, "Can't use \(how.rawValue) on \"\(field.name.string)\"")
            return nil
        }
        sql = aggregateSql(how, row.sql, dataType: row.dataType)
        dataType = aggregateType(how, row.dataType)
    }
    let name = "t\(index)"
    context.stages.marks.select.append("\(sql) AS \"\(name)\"")
    return (name, dataType)
}

/// The same conditions for step 9, as a test on a mark's value
private func markTest(
    _ condition: FilterCondition, _ dataType: DataType, _ env: FilterEnv, _ path: JSONPath
) -> MarkTest? {
    switch condition {
    case .list(let list):
        return .list(values: list.values, exclude: list.exclude)
    case .special(let special):
        return .special(keep: special.keep)
    case .wildcard(let wildcard):
        return .wildcard(
            mode: wildcard.mode, pattern: wildcard.pattern, exclude: wildcard.exclude)
    case .range(let range):
        func bound(_ value: RangeBound?) -> (resolved: MarkBound?, ok: Bool) {
            guard let value else { return (nil, true) }
            let scalar: Scalar
            switch value {
            case .number(let number): scalar = .number(number)
            case .text(let text): scalar = .string(text)
            case .parameter(let reference):
                guard let found = parameterValue(reference, env, path) else { return (nil, false) }
                scalar = found
            }
            switch scalar {
            case .number(let number): return (.number(number), true)
            case .string(let text): return (.text(text.string), true)
            default: return (nil, true)
            }
        }
        let (min, minOk) = bound(range.min)
        let (max, maxOk) = bound(range.max)
        guard minOk, maxOk else { return nil }
        return .range(min: min, max: max, before: nil, includeNull: range.includeNull)
    case .relativeDate(let relative):
        guard let bounds = relativeBounds(relative, dataType, env, path) else { return nil }
        return .range(
            min: .text(bounds.start), max: nil, before: bounds.end,
            includeNull: relative.includeNull)
    default:
        env.report.error(
            path,
            "A \(conditionKind(condition)) condition can't be used on a table calc filter")
        return nil
    }
}

/// Step 9: one post step per table calc filter, after the table calcs and totals
func placeTableCalcFilters(_ context: inout StageContext) {
    let env = envOf(context)

    for (index, filter) in context.sheet.filters.enumerated() where filter.stage == .tableCalc {
        let filterPath = path("filters", .index(index))
        guarded(context.report, filterPath) {
            // A quick table calc on the filter's field comes with #106, which computes it
            if filter.tableCalc != nil {
                context.report.error(filterPath, "Table calculations are not supported yet")
                return
            }
            guard let column = maskColumn(filter, &context, env, filterPath, index: index),
                let keep = markTest(filter.condition, column.dataType, env, filterPath)
            else { return }
            context.post.append(
                .tableCalcFilter(filter: filter.id, column: column.name, keep: keep))
        }
    }
}
