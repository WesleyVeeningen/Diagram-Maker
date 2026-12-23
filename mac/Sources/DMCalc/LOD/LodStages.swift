import DMCore
import DMSpec

// The two places the compiler (DMCompiler/Extensions.swift) hands LODs their stages (port of
// src/calc/lod/stages.ts):
//
// - addFixedLods, right after the row-level calcs: every FIXED the query reads becomes a step 4
//   CTE joined into the rows stage
// - addViewLods: every measure that reads an INCLUDE or EXCLUDE is computed in step 6 and looked
//   up per mark
//
// DMCalc can't see the compiler's `StageContext`, so these take the parts they read in
// `LodStageContext` and leave what they add in the planner (`takeOutput`) and in `problems`.

/// A column of the marks query, as LODs read it
public struct LodColumn: Hashable, Sendable {
    public var name: String
    public var role: Role
    public var sql: String
    public var field: Id?
    public var aggregation: Aggregation?
    public var date: DateOption?
    public var pills: [Id]

    public init(
        name: String, role: Role, sql: String, field: Id?, aggregation: Aggregation?,
        date: DateOption?, pills: [Id]
    ) {
        self.name = name
        self.role = role
        self.sql = sql
        self.field = field
        self.aggregation = aggregation
        self.date = date
        self.pills = pills
    }
}

/// A header level sorted by a field
public struct LodSort: Hashable, Sendable {
    public var field: Id
    public var path: JSONPath

    public init(field: Id, path: JSONPath) {
        self.field = field
        self.path = path
    }
}

public struct LodProblem: Hashable, Sendable {
    public var path: JSONPath
    public var message: String
}

/// The compiler's stages as far as LODs read or rewrite them
public struct LodStageContext: Sendable {
    public var sheet: Sheet
    public var dataSource: DataSource
    /// Everything compiled so far that runs after step 4
    public var rowColumns: [String]
    public var dimensionFilters: [String]
    public var marksSelect: [String]
    public var marksHaving: [String]
    public var orderBy: [String]
    public var columns: [LodColumn]
    public var sorts: [LodSort]
    /// Filled in by the hooks: errors on pills and filters
    public var problems: [LodProblem] = []

    public init(
        sheet: Sheet, dataSource: DataSource, rowColumns: [String], dimensionFilters: [String],
        marksSelect: [String], marksHaving: [String], orderBy: [String], columns: [LodColumn],
        sorts: [LodSort]
    ) {
        self.sheet = sheet
        self.dataSource = dataSource
        self.rowColumns = rowColumns
        self.dimensionFilters = dimensionFilters
        self.marksSelect = marksSelect
        self.marksHaving = marksHaving
        self.orderBy = orderBy
        self.columns = columns
        self.sorts = sorts
    }

    fileprivate mutating func report(_ path: JSONPath, _ message: String) {
        problems.append(LodProblem(path: path, message: message))
    }
}

/// What to tell the user about a planning failure
private func message(of error: Error) -> String {
    switch error {
    case let error as CalcSqlError: error.message
    case let error as LodError: error.message
    default: "\(error)"
    }
}

// MARK: Step 4: FIXED

public func addFixedLods(_ context: inout LodStageContext, _ planner: LodPlanner) {
    let dataSource = context.dataSource

    checkFilters(&context, planner)
    addFilteredCalcs(&context, planner)

    // Everything compiled so far that runs after step 4
    let sql =
        (context.rowColumns + planner.pendingRowColumns + context.dimensionFilters
        + context.marksSelect + context.marksHaving + context.orderBy)
        .joined(separator: "\n")
    if fixedKeysIn(sql).isEmpty { return }

    // The FIXED columns in it come from calcs and filter formulas: compile those again,
    // remembering each FIXED, so its column can be planned
    for field in dataSource.fields {
        if case .calc(let calc) = field { planner.collect(calc.formula, fieldId: calc.base.id) }
    }
    let formulas =
        context.sheet.filters.compactMap { formulaOf($0.condition) }
        + dataSource.dataSourceFilters.compactMap { filter -> JSString? in
            if case .formula(let condition) = filter.condition { return condition.formula }
            return nil
        }
    for formula in formulas { planner.collect(formula) }
    do {
        try planner.joinFixedIntoRows(sql)
    } catch {
        context.report(JSONPath(), message(of: error))
    }
}

private func formulaOf(_ condition: FilterCondition) -> JSString? {
    if case .formula(let formula) = condition { return formula.formula }
    return nil
}

/// Filters after step 4 and sorts read a row-level calc as a column of the rows stage, like a
/// filter on a FIXED result (architecture.md §6, step 5). The compiler only adds the calcs on
/// shelves, so add the ones that are only filtered or sorted on.
private func addFilteredCalcs(_ context: inout LodStageContext, _ planner: LodPlanner) {
    let ids =
        context.sheet.filters.filter { $0.stage != .context }.map(\.field)
        + context.sorts.map(\.field)
    var seen = Set<Id>()
    for id in ids where seen.insert(id).inserted {
        guard case .calc(let calc)? = findField(context.dataSource, id),
            let quoted = try? quoteIdentifier(calc.base.id)
        else { continue }
        let column = " AS \(quoted)"
        if (context.rowColumns + planner.pendingRowColumns).contains(where: { $0.hasSuffix(column) }
        ) {
            continue
        }
        if case .ok(let sql, _, let level) = formulaToSql(
            calc.formula, planner.plain, fieldId: calc.base.id),
            level == .row || level == .constant
        {
            planner.addRowColumn("\(sql)\(column)")
        }
    }
}

/// What a formula or a field reads, through the calcs it uses
private final class LodUse: @unchecked Sendable {
    var fixed = false
    var view = false
}

private func lodUse(_ planner: LodPlanner, _ formula: JSString?) -> LodUse {
    let use = LodUse()
    guard let formula else { return use }
    var scope = planner.plain
    scope.translate = { expr, _ in
        if case .lod(let type, _, _, _) = expr.kind {
            if type == .fixed { use.fixed = true } else { use.view = true }
        }
        return nil
    }
    _ = formulaToSql(formula, scope)
    return use
}

private func isAggregate(_ planner: LodPlanner, _ formula: JSString) -> Bool {
    if case .ok(_, _, let level) = formulaToSql(formula, planner.plain) {
        return level == .aggregate
    }
    return false
}

private func calcFormula(_ dataSource: DataSource, _ fieldId: Id?) -> JSString? {
    guard let fieldId, case .calc(let calc)? = findField(dataSource, fieldId) else { return nil }
    return calc.formula
}

/// Everything a filter reads: its field, the field Top N or a condition ranks by, its formula
private func filterUse(
    _ planner: LodPlanner, _ dataSource: DataSource, field: Id, by: Id?, formula: JSString?
) -> (fixed: Bool, view: Bool) {
    let formulas = [calcFormula(dataSource, field), calcFormula(dataSource, by), formula]
    let uses = formulas.map { lodUse(planner, $0) }
    return (uses.contains { $0.fixed }, uses.contains { $0.view })
}

private let beforeFixed =
    "FIXED level of detail expressions run after context and data source filters"
private let beforeViewLod = "INCLUDE and EXCLUDE run after dimension filters"

/// A filter can only read an LOD that is computed before its step
private func checkFilters(_ context: inout LodStageContext, _ planner: LodPlanner) {
    let dataSource = context.dataSource

    for (index, filter) in dataSource.dataSourceFilters.enumerated() {
        var formula: JSString?
        if case .formula(let condition) = filter.condition { formula = condition.formula }
        let use = filterUse(planner, dataSource, field: filter.field, by: nil, formula: formula)
        if use.fixed || use.view {
            context.report(path("dataSource", "dataSourceFilters", .index(index)), beforeFixed)
        }
    }

    for (index, filter) in context.sheet.filters.enumerated() {
        var by: Id?
        var formula: JSString?
        var picksMembers = false
        switch filter.condition {
        case .topN(let topN):
            by = topN.by
            picksMembers = true
        case .compare(let compare):
            by = compare.by
            picksMembers = true
        case .formula(let condition):
            formula = condition.formula
        default:
            break
        }
        let use = filterUse(planner, dataSource, field: filter.field, by: by, formula: formula)
        if !use.fixed && !use.view { continue }
        let filterPath = path("filters", .index(index))
        // Top N and aggregate conditions pick members in step 4 CTEs over ctx (#93)
        if let formula, isAggregate(planner, formula) { picksMembers = true }

        if filter.stage == .context {
            context.report(
                filterPath,
                "\(use.fixed ? beforeFixed : beforeViewLod), so a context filter can't use one")
        } else if filter.stage == .dimension && picksMembers {
            context.report(
                filterPath, "Top N and condition filters can't use level of detail expressions yet")
        } else if filter.stage == .dimension && use.view {
            context.report(filterPath, "\(beforeViewLod), so a dimension filter can't use one")
        } else if use.view {
            context.report(filterPath, "Filters on INCLUDE or EXCLUDE results aren't supported yet")
        }
    }

    for sort in context.sorts
    where lodUse(planner, calcFormula(dataSource, sort.field)).view {
        context.report(sort.path, "Sorting by INCLUDE or EXCLUDE results isn't supported yet")
    }
}

private enum PathStep: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral {
    case key(String)
    case index(Int)

    init(stringLiteral value: String) { self = .key(value) }
    init(integerLiteral value: Int) { self = .index(value) }
}

/// `path("filters", 0)` is the diagnostic path `filters[0]`
private func path(_ steps: PathStep...) -> JSONPath {
    steps.reduce(JSONPath()) { path, step in
        switch step {
        case .key(let key): path.appending(key)
        case .index(let index): path.appending(index)
        }
    }
}

// MARK: Step 6: INCLUDE and EXCLUDE

public func addViewLods(_ context: inout LodStageContext, _ planner: LodPlanner) {
    // The view's level of detail: every dimension in the query
    let view = context.columns.filter { $0.role == .dimension }.map {
        LodDim(sql: $0.sql, field: $0.field, date: dateKey($0.date))
    }

    for column in context.columns {
        guard let id = column.field, case .calc(let calc)? = findField(context.dataSource, id)
        else { continue }
        let columnPath = pillPath(context.sheet, column.pills.first)
        let measure = viewMeasure(planner, calc, column)
        switch measure {
        case .none:
            continue
        case .failed(let message):
            context.report(columnPath, "\"\(calc.base.name.string)\": \(message)")
        case .formula(let formula, let fieldId):
            do {
                let sql = try planner.viewMeasure(formula, fieldId: fieldId, view: view)
                let selected = "\(column.sql) AS \(try quoteIdentifier(column.name))"
                guard let index = context.marksSelect.firstIndex(of: selected) else {
                    throw LodError("\"\(calc.base.name.string)\" isn't in the query.")
                }
                context.marksSelect[index] = "\(sql) AS \(try quoteIdentifier(column.name))"
                if let at = context.columns.firstIndex(where: { $0.name == column.name }) {
                    context.columns[at].sql = sql
                }
            } catch {
                context.report(columnPath, message(of: error))
            }
        }
    }
}

private enum ViewMeasure {
    case formula(JSString, fieldId: Id?)
    case failed(String)
    case none
}

/// The aggregate formula to compute a column at the view's level of detail, when it reads an
/// INCLUDE or EXCLUDE
private func viewMeasure(_ planner: LodPlanner, _ field: CalcField, _ column: LodColumn)
    -> ViewMeasure
{
    if column.aggregation == .agg {
        return readsViewLod(column.sql) ? .formula(field.formula, fieldId: field.base.id) : .none
    }
    guard
        case .ok(_, _, let level) = formulaToSql(
            field.formula, planner.plain, fieldId: field.base.id), level == .viewLod
    else { return .none }

    if column.role == .dimension {
        return .failed("INCLUDE and EXCLUDE results are measures. Aggregate it, like SUM.")
    }
    guard let aggregation = column.aggregation else {
        return .failed("INCLUDE and EXCLUDE need aggregated measures (Analysis → Aggregate).")
    }
    if let date = column.date, date != .exact {
        return .failed("Dates of INCLUDE and EXCLUDE results can't be cut to a date part yet.")
    }
    let name = field.base.name.string.replacingOccurrences(of: "]", with: "]]")
    return .formula(JSString("\(aggregation.rawValue.uppercased())([\(name)])"), fieldId: nil)
}

/// A pill's date option the way LodDim writes it: `part:year`, `trunc:month`
private func dateKey(_ date: DateOption?) -> String? {
    switch date {
    case .part(let part): "part:\(part.rawValue)"
    case .trunc(let level): "trunc:\(level.rawValue)"
    case .exact, nil: nil
    }
}

/// Where a pill sits, as a diagnostic path (the way compile() reports pills)
private func pillPath(_ sheet: Sheet, _ pillId: Id?) -> JSONPath {
    guard let pillId, let located = findPill(sheet, pillId) else { return JSONPath() }
    switch located.location {
    case .shelf(let shelf, let index):
        return path(.key(shelf.rawValue), .index(index))
    case .marks(let layerId, let encoding, let index):
        let layerIndex = sheet.layers.firstIndex { $0.id == layerId } ?? -1
        let base = path("layers", .index(layerIndex), "encodings", .key(encoding.name))
        if case .list = encoding { return base.appending(index) }
        return base
    }
}
