import DMCore
import DMSpec
import Foundation

// Level of detail expressions as CTEs (port of src/calc/lod/plan.ts; architecture.md §6, §7.3;
// calculations.md §4).
//
// A calc compiles an LOD to a column name made from what it computes (LodToken.swift). The
// planner turns those names into CTEs and joins, in the step of the order of operations each one
// belongs to:
//
//   FIXED             step 4: GROUP BY its dims over ctx, LEFT JOINed into the rows stage, so it
//                     is a row-level column for everything after it
//   INCLUDE, EXCLUDE  step 6: GROUP BY (view dims ∪ / − its dims) over dimf, so it sees the
//                     dimension filters
//
// INCLUDE and EXCLUDE only have a value inside an aggregate, like AVG({INCLUDE ...}). How that
// aggregate reads them depends on what else it reads:
//
// - Only LODs (and constants): the aggregate runs over the LOD's own rows, one per combination
//   of its dims. AVG({INCLUDE [Category] : SUM([Sales])}) is the average of the category totals,
//   however many rows each category has, and SUM({EXCLUDE [Year] : ...}) is the one value the
//   mark gets, not that value times its rows.
// - Fields too, like SUM([Sales] - {EXCLUDE ...}): the LOD is joined to every row on its dims
//   and the aggregate runs over the rows.
//
// LODs nest: the dims of an INCLUDE or EXCLUDE are relative to the LOD around it, or to the view
// at the top. An LOD inside a FIXED runs over ctx like the FIXED does.

/// One dimension of a level of detail: SQL over the rows, and the field it reads when it is a
/// field or a date part or truncation of one, like YEAR([Order Date]) (`part:year`)
public struct LodDim: Hashable, Sendable {
    public var sql: String
    public var field: Id?
    /// `part:<part>` or `trunc:<level>`; nil for the field as it is
    public var date: String?

    public init(sql: String, field: Id? = nil, date: String? = nil) {
        self.sql = sql
        self.field = field
        self.date = date
    }
}

public struct LodCte: Hashable, Sendable {
    public var name: String
    public var sql: String
}

/// What the planner added to the query's stages since the last `takeOutput`
public struct LodOutput: Sendable {
    /// Step 4 CTEs, over ctx
    public var fixed: [LodCte] = []
    /// The rows stage: FIXED results joined to every row
    public var rowColumns: [String] = []
    public var rowJoins: [String] = []
    /// Step 6 CTEs, over dimf. Their input is `viewInput` until `pointViewLods(at:)`.
    public var viewLod: [LodCte] = []

    /// Points the step 6 CTEs at their input, once every stage before them is known
    public mutating func pointViewLods(at relation: String) {
        for index in viewLod.indices {
            viewLod[index].sql = viewLod[index].sql.replacingOccurrences(
                of: viewInput, with: relation)
        }
    }
}

/// Stands in for the step 6 input until every stage before it is known. It has a NUL, which no
/// user text can put in the SQL (quoting refuses it).
private let viewInput = "\u{0}view\u{0}"

/// A failure that isn't tied to one node of a formula
public struct LodError: Error, Equatable, Sendable, CustomStringConvertible {
    public var message: String

    public init(_ message: String) {
        self.message = message
    }

    public var description: String { message }
}

/// Where an LOD runs: step 4 (over ctx) or step 6 (over dimf)
enum LodStep: String {
    case fixed, view
}

private func key(_ index: Int) -> String { "\"$k\(index)\"" }
private let value = "\"$value\""

private struct FixedDefinition {
    var checked: Checked
    var node: Expr
}

/// A planned INCLUDE or EXCLUDE (or an aggregate over them): a CTE with one row per combination
/// of `dims`, keyed "$k0", "$k1", ... in that order, with its value in "$value"
struct PlannedLod {
    var name: String
    var dims: [LodDim]
}

/// One planner per query, shared by both hooks. It is only used from one thread during one
/// `compile`, in one synchronous call chain, so the scopes it hands out may capture it.
public final class LodPlanner: @unchecked Sendable {
    /// The calc scope, without any LOD handling: LODs compile to their tokens
    let plain: SqlScope
    /// The relation step 4 reads: ctx, or whatever stands in for it
    private let fixedRelation: String

    private var output = LodOutput()
    private var definitions: [String: FixedDefinition] = [:]
    private var fixedCtes = Set<String>()
    private var fixedRows = Set<String>()
    private var ctes: [String: String] = [:]
    private var count = 0

    public init(scope: SqlScope, fixedRelation: String) {
        var plain = scope
        plain.translate = nil
        self.plain = plain
        self.fixedRelation = fixedRelation
    }

    /// What was added since the last call
    public func takeOutput() -> LodOutput {
        defer { output = LodOutput() }
        return output
    }

    /// Row columns added since the last `takeOutput`
    var pendingRowColumns: [String] { output.rowColumns }

    func addRowColumn(_ sql: String) { output.rowColumns.append(sql) }

    /// The same scope, remembering every FIXED it passes, so its token can be planned later
    var collecting: SqlScope {
        var scope = plain
        scope.translate = { [self] expr, translator in
            guard case .lod(let type, let dims, let body, _) = expr.kind, type == .fixed
            else { return nil }
            let token = try lodToken(type, dims: dims, body: body, translator)
            if let key = fixedKeysIn(token).first, definitions[key] == nil {
                definitions[key] = FixedDefinition(checked: translator.checked, node: expr)
            }
            return token
        }
        return scope
    }

    /// Remembers the FIXED LODs of a formula, so the tokens other code compiled can be planned
    func collect(_ formula: JSString, fieldId: Id? = nil) {
        _ = formulaToSql(formula, collecting, fieldId: fieldId)
    }

    // MARK: FIXED (step 4)

    /// Makes every FIXED column the SQL reads a column of the rows stage
    func joinFixedIntoRows(_ sql: String) throws {
        for key in fixedKeysIn(sql) { try fixedIntoRows(key) }
    }

    private func fixedIntoRows(_ key: String) throws {
        if fixedRows.contains(key) { return }
        fixedRows.insert(key)
        let dims = try fixedDims(key)
        // A FIXED whose dims read another FIXED joins after it
        for inner in fixedKeysIn(dims.joined(separator: " ")) { try fixedIntoRows(inner) }
        output.rowJoins.append(joinFixed(key, dims))
        output.rowColumns.append(FixedNames(key).value)
    }

    /// The dims of a FIXED as SQL over the rows, and its CTE in step 4
    private func fixedDims(_ key: String) throws -> [String] {
        guard let definition = definitions[key] else {
            throw LodError("A level of detail expression is missing.")
        }
        let checked = definition.checked
        guard case .lod(_, let nodeDims, let body, _) = definition.node.kind else {
            throw LodError("A level of detail expression is missing.")
        }
        let dims = try nodeDims.map { try dimOf(checked, $0) }

        if !fixedCtes.contains(key) {
            fixedCtes.insert(key)
            let names = FixedNames(key)
            let sql = try grouped(
                dims, checked, body, .fixed, key: { names.dim($0) }, value: names.value)
            output.fixed.append(LodCte(name: names.cte, sql: sql))
        }
        return dims.map(\.sql)
    }

    /// The token of a FIXED, remembered so it can be planned
    func fixedToken(_ node: Expr, _ checked: Checked) throws -> String {
        try compile(checked, node, collecting)
    }

    // MARK: INCLUDE and EXCLUDE (step 6, or step 4 inside a FIXED)

    /// The measure of a calc at the view's level of detail, as SQL for the marks SELECT. The
    /// value comes from its own CTE, looked up by the view's dims.
    func viewMeasure(_ formula: JSString, fieldId: Id?, view: [LodDim]) throws -> String {
        let parsed = parse(formula)
        guard let ast = parsed.ast else { throw LodError("The formula has errors.") }
        let checked = check(ast, checkEnv(plain, fieldId: fieldId))
        if let error = checked.diagnostics.first(where: { $0.severity == .error }) {
            throw LodError(error.message)
        }

        let sql = try grouped(view, checked, checked.ast, .view, key: key, value: value)
        let name = addCte(.view, "lod_mark", sql)
        let lookup = "SELECT \(name).\(value) FROM \(name)"
        // One row for the whole view: ANY_VALUE keeps the marks query a single row
        if view.isEmpty { return "ANY_VALUE((\(lookup)))" }
        // Its own SELECT item, so GROUP BY ALL groups by it: safe, since it only depends on the
        // view's dims (DuckDB refuses a correlated subquery inside an aggregate)
        let match = view.enumerated()
            .map { "\(name).\(key($0.offset)) IS NOT DISTINCT FROM \($0.element.sql)" }
            .joined(separator: " AND ")
        return "(\(lookup) WHERE \(match))"
    }

    /// An INCLUDE or EXCLUDE inside something at level `level`: a CTE at its own dims
    func planViewLod(_ node: Expr, _ checked: Checked, level: [LodDim], step: LodStep) throws
        -> PlannedLod
    {
        guard case .lod(let type, let nodeDims, let body, _) = node.kind else {
            throw LodError("A level of detail expression is missing.")
        }
        var own: [LodDim] = []
        for dim in nodeDims {
            var planned = try dimOf(checked, dim)
            let read = fieldOf(dim)
            planned.field = read.field
            planned.date = read.date
            own.append(planned)
        }
        let dims =
            type == .include
            ? level + own.filter { dim in !level.contains { sameDim($0, dim) } }
            : level.filter { l in !own.contains { excludes($0, l) } }
        let sql = try grouped(dims, checked, body, step, key: key, value: value)
        return PlannedLod(name: addCte(step, "lod_\(type.rawValue)", sql), dims: dims)
    }

    /// An aggregate that only reads INCLUDE and EXCLUDE results, run over their rows: one per
    /// combination of all their dims. Keyed by the dims it shares with `level`.
    func planTupleAggregate(
        _ aggregate: String, _ lods: [PlannedLod], level: [LodDim], step: LodStep
    )
        throws -> PlannedLod
    {
        var all: [LodDim] = []
        for lod in lods {
            for dim in lod.dims where !all.contains(where: { $0.sql == dim.sql }) {
                all.append(dim)
            }
        }
        func at(_ dim: LodDim) -> String {
            "g.\"$g\(all.firstIndex { $0.sql == dim.sql } ?? 0)\""
        }
        let keys = all.filter { dim in level.contains { $0.sql == dim.sql } }

        let combinations: String
        if all.isEmpty {
            combinations = "SELECT 1"
        } else {
            let columns = all.enumerated().map { "\($0.element.sql) AS \"$g\($0.offset)\"" }
            combinations =
                "SELECT DISTINCT \(columns.joined(separator: ", "))\n"
                + "FROM \(try input(step, all.map(\.sql)))"
        }
        let select =
            keys.enumerated().map { "\(at($0.element)) AS \(key($0.offset))" }
            + ["\(aggregate) AS \(value)"]
        let joins = lods.map { joinOn($0.name, $0.dims.map(at)) }
        var sql = "SELECT \(select.joined(separator: ", "))\nFROM (\(combinations)) AS g"
        sql += joins.map { "\n\($0)" }.joined()
        if !keys.isEmpty { sql += "\nGROUP BY ALL" }
        return PlannedLod(name: addCte(step, "lod_agg", sql), dims: keys)
    }

    // MARK: Shared

    /// SELECT dims, value FROM the step's input, grouped by the dims. `root` is an aggregate.
    func grouped(
        _ dims: [LodDim], _ checked: Checked, _ root: Expr, _ step: LodStep,
        key: (Int) -> String, value: String
    ) throws -> String {
        let run = LodRun(self, level: dims, step: step)
        let sql = try compile(checked, root, run.scope)
        let select =
            dims.enumerated().map { "\($0.element.sql) AS \(key($0.offset))" }
            + ["\(sql) AS \(value)"]
        let texts = dims.map(\.sql) + [sql] + run.joins
        var query = "SELECT \(select.joined(separator: ", "))\nFROM \(try input(step, texts))"
        query += run.joins.map { "\n\($0)" }.joined()
        if !dims.isEmpty { query += "\nGROUP BY ALL" }
        return query
    }

    /// The relation SQL in this step reads. FIXED columns the texts read are joined to it in
    /// step 4; in step 6 they are already columns of the rows.
    func input(_ step: LodStep, _ texts: [String]) throws -> String {
        let keys = fixedKeysIn(texts.joined(separator: " "))
        if step == .view {
            for key in keys { try fixedIntoRows(key) }
            return viewInput
        }
        var joins: [String] = []
        var joined = Set<String>()
        func join(_ key: String) throws {
            if !joined.insert(key).inserted { return }
            let dims = try fixedDims(key)
            for inner in fixedKeysIn(dims.joined(separator: " ")) { try join(inner) }
            joins.append(joinFixed(key, dims))
        }
        for key in keys { try join(key) }
        return ([fixedRelation] + joins).joined(separator: "\n")
    }

    /// One CTE per distinct query, in the step it belongs to
    func addCte(_ step: LodStep, _ prefix: String, _ sql: String) -> String {
        let id = "\(step.rawValue)|\(sql)"
        if let known = ctes[id] { return known }
        count += 1
        let name = "\(prefix)_\(count)"
        ctes[id] = name
        let cte = LodCte(name: name, sql: sql)
        if step == .fixed {
            output.fixed.append(cte)
        } else {
            output.viewLod.append(cte)
        }
        return name
    }

    /// A dimension of an LOD as row-level SQL (FIXED results in it are tokens)
    private func dimOf(_ checked: Checked, _ dim: Expr) throws -> LodDim {
        LodDim(sql: try compile(checked, dim, collecting))
    }

    /// The field a dim reads, when it is [Field], YEAR([Field]) and the like, DATEPART('part',
    /// [Field]) or DATETRUNC('level', [Field]). The view's date pills compile to other SQL than
    /// these functions, so dims are matched by field and date, not by SQL alone.
    private func fieldOf(_ dim: Expr) -> (field: Id?, date: String?) {
        if case .field(let name, _) = dim.kind { return (fieldId(name), nil) }
        guard case .call(let name, _, let args) = dim.kind else { return (nil, nil) }
        if args.count == 1, case .field(let field, _) = args[0].kind,
            datePartFunctions.contains(name)
        {
            return (fieldId(field), "part:\(name.lowercased())")
        }
        let cut = ["DATEPART": "part", "DATETRUNC": "trunc"][name]
        if let cut, args.count == 2, case .string(let level) = args[0].kind,
            case .field(let field, _) = args[1].kind
        {
            return (fieldId(field), "\(cut):\(lowercased(level).string)")
        }
        return (nil, nil)
    }

    func fieldId(_ name: JSString) -> Id? {
        let lower = lowercased(name)
        let fields = plain.fields
        return (fields.first { $0.name == name } ?? fields.first { lowercased($0.name) == lower })?
            .id
    }

    func isCalc(_ name: JSString) -> Bool {
        guard let id = fieldId(name), let field = plain.fields.first(where: { $0.id == id })
        else { return false }
        if case .calc = field { return true }
        return false
    }

    func compile(_ checked: Checked, _ expr: Expr, _ scope: SqlScope) throws -> String {
        switch exprToSql(checked, expr, scope) {
        case .ok(let sql, _, _): return sql
        case .failed(let diagnostics):
            throw CalcSqlError(
                diagnostics.first?.message ?? "Not a valid formula.", at: expr.span)
        }
    }
}

/// What an aggregate's argument reads, found while compiling it
private struct ArgumentUse {
    var lods: [PlannedLod] = []
    /// A field (not through an LOD) or a FIXED result: the aggregate must run over the rows
    var readsRows = false
}

/// Compiling one aggregate expression at one level of detail: the joins it needs on top of its
/// step's input
private final class LodRun: @unchecked Sendable {
    private(set) var joins: [String] = []
    private let planner: LodPlanner
    private let level: [LodDim]
    private let step: LodStep
    private var joined = Set<String>()
    private var use: ArgumentUse?
    /// Aggregate calls being compiled the usual way right now
    private var plainCalls = Set<ObjectIdentifier>()

    init(_ planner: LodPlanner, level: [LodDim], step: LodStep) {
        self.planner = planner
        self.level = level
        self.step = step
    }

    var scope: SqlScope {
        var scope = planner.plain
        scope.translate = { [self] expr, translator in try translate(expr, translator) }
        return scope
    }

    private func translate(_ expr: Expr, _ translator: any NodeTranslator) throws -> String? {
        switch expr.kind {
        case .lod(let type, _, _, _):
            if type == .fixed {
                use?.readsRows = true
                return try planner.fixedToken(expr, translator.checked)
            }
            // The checker only lets INCLUDE and EXCLUDE results into an aggregate
            guard use != nil else {
                throw CalcSqlError("INCLUDE and EXCLUDE must be aggregated.", at: expr.span)
            }
            let lod = try planner.planViewLod(expr, translator.checked, level: level, step: step)
            if !use!.lods.contains(where: { $0.name == lod.name }) { use!.lods.append(lod) }
            return "\(lod.name).\(value)"
        case .field(let name, _):
            if use != nil && !planner.isCalc(name) { use!.readsRows = true }
            return nil
        case .call:
            if !plainCalls.contains(ObjectIdentifier(expr)),
                aggregatesViewLod(expr, translator.checked)
            {
                return try aggregate(expr, translator)
            }
            return nil
        default:
            return nil
        }
    }

    /// An aggregate over INCLUDE or EXCLUDE results
    private func aggregate(_ call: Expr, _ translator: any NodeTranslator) throws -> String {
        use = ArgumentUse()
        plainCalls.insert(ObjectIdentifier(call))
        let sql: String
        var found: ArgumentUse
        do {
            // A fresh compile, so a calc inlined earlier is compiled (and seen) again
            sql = try planner.compile(translator.checked, call, scope)
            found = use ?? ArgumentUse()
        } catch {
            use = nil
            plainCalls.remove(ObjectIdentifier(call))
            throw error
        }
        use = nil
        plainCalls.remove(ObjectIdentifier(call))

        if found.readsRows {
            for lod in found.lods { join(lod) }
            return sql
        }
        let tuples = try planner.planTupleAggregate(sql, found.lods, level: level, step: step)
        join(tuples)
        // The same value on every row of the group
        return "ANY_VALUE(\(tuples.name).\(value))"
    }

    private func join(_ lod: PlannedLod) {
        if !joined.insert(lod.name).inserted { return }
        joins.append(joinOn(lod.name, lod.dims.map(\.sql)))
    }
}

/// An aggregate function call (not MIN(a, b)) with an INCLUDE or EXCLUDE in its arguments
private func aggregatesViewLod(_ call: Expr, _ checked: Checked) -> Bool {
    guard case .call(let name, _, let args) = call.kind,
        findFunction(upperCased: name)?.category == .aggregate,
        checked.info[call.id]?.level == .aggregate
    else { return false }
    return args.contains { checked.info[$0.id]?.level == .viewLod }
}

/// LEFT JOIN a CTE keyed "$k0", "$k1", ... on these expressions, null matching null (a null
/// dimension value is its own group). With no keys it has one row: CROSS JOIN.
private func joinOn(_ name: String, _ on: [String]) -> String {
    if on.isEmpty { return "CROSS JOIN \(name)" }
    let match = on.enumerated().map {
        "\($0.element) IS NOT DISTINCT FROM \(name).\(key($0.offset))"
    }
    return "LEFT JOIN \(name) ON \(match.joined(separator: " AND "))"
}

private func joinFixed(_ key: String, _ dims: [String]) -> String {
    let names = FixedNames(key)
    if dims.isEmpty { return "CROSS JOIN \(names.cte)" }
    let match = dims.enumerated()
        .map { "\($0.element) IS NOT DISTINCT FROM \(names.cte).\(names.dim($0.offset))" }
    return "LEFT JOIN \(names.cte) ON \(match.joined(separator: " AND "))"
}

/// Date parts written as their own function: YEAR([Order Date]) is DATEPART('year', ...)
private let datePartFunctions: Set<String> = ["YEAR", "QUARTER", "MONTH", "WEEK", "DAY"]

/// INCLUDE of a dim the level already has adds nothing
private func sameDim(_ level: LodDim, _ dim: LodDim) -> Bool {
    if level.sql == dim.sql { return true }
    return dim.field != nil && level.field == dim.field && level.date == dim.date
}

/// EXCLUDE of a field drops it from the level at any date level; EXCLUDE YEAR([Order Date]) only
/// drops the year
private func excludes(_ dim: LodDim, _ level: LodDim) -> Bool {
    if level.sql == dim.sql { return true }
    if dim.field == nil || level.field != dim.field { return false }
    return dim.date == nil || dim.date == level.date
}
