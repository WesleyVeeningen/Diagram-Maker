import DMCalc
import DMCore
import DMSpec

// Groups and sets in the compiler (#108; port of the group and set parts of
// src/compiler/columns.ts and `addSetCtes` in src/compiler/extensions.ts). The SQL itself comes
// from DMCalc/Params. This file tells it what a field, an aggregate or a formula is in a query.

/// A group: a CASE over the field it is made from
func groupFieldSql(
    _ group: GroupField, _ dataSource: DataSource, path: JSONPath, report: Report, seen: [Id],
    parameters: [Parameter]
) -> String? {
    let name = group.base.name.string
    guard let of = findField(dataSource, group.of), !seen.contains(group.base.id) else {
        report.error(path, "Group \"\(name)\" points at a missing field")
        return nil
    }
    guard
        let inner = fieldSql(
            of, dataSource, path: path, report: report, seen: seen + [group.base.id],
            parameters: parameters)
    else { return nil }
    do {
        return try groupSql(inner, group, dataType: of.dataType)
    } catch {
        report.error(path, "Group \"\(name)\": \(error)")
        return nil
    }
}

/// A set: TRUE or FALSE per row, IN (...) for a fixed set, EXISTS over the set's own step 4 CTE
/// for a computed one (`placeSetCtes`)
func setFieldSql(
    _ set: SetField, _ dataSource: DataSource, path: JSONPath, report: Report, seen: [Id],
    parameters: [Parameter]
) -> String? {
    switch setMembershipSql(set, setEnv(dataSource, parameters, seen: seen)) {
    case .success(let sql): return sql
    case .failure(let error):
        report.error(path, error.message)
        return nil
    }
}

/// A set as a dimension draws In and Out headers. In calcs and filters it stays TRUE/FALSE.
func inOutSql(_ test: String) -> String {
    "CASE WHEN \(test) THEN 'In' ELSE 'Out' END"
}

/// What sets read: the dimension they are on, aggregates and condition formulas per member. The
/// dimension is read like any field. Aggregates and formulas only run inside a set's CTE over
/// ctx, where row-level calcs aren't columns yet, so `inline` compiles calcs in place there.
func setEnv(
    _ dataSource: DataSource, _ parameters: [Parameter], seen: [Id] = [], inline: Bool = false
)
    -> SetEnv
{
    @Sendable func read(_ field: Field, _ seen: [Id]) -> Result<String, ParamError> {
        let report = Report()
        guard
            let sql = fieldSql(
                field, dataSource, path: JSONPath(), report: report, seen: seen,
                parameters: parameters)
        else {
            return .failure(
                ParamError(
                    report.diagnostics.first?.message ?? "Can't read \"\(field.name.string)\""))
        }
        return .success(sql)
    }
    @Sendable func rowSql(_ field: Field) -> Result<String, ParamError> {
        guard case .calc(let calc) = field else { return read(field, seen) }
        switch compileCalc(calc, dataSource, parameters) {
        case .failed:
            return .failure(ParamError("\"\(field.name.string)\" has errors"))
        case .ok(_, _, .aggregate):
            return .failure(ParamError("\"\(field.name.string)\" aggregates itself"))
        case .ok(let sql, _, _):
            return .success(sql)
        }
    }
    func dimension(_ id: Id) -> Result<(sql: String, dataType: DataType), ParamError> {
        guard let field = findField(dataSource, id) else {
            return .failure(ParamError("field \"\(id.string)\" doesn't exist"))
        }
        if seen.contains(field.id) { return .failure(ParamError("it reads itself")) }
        let sql: Result<String, ParamError>
        if inline, case .calc = field { sql = rowSql(field) } else { sql = read(field, seen) }
        return sql.map { (sql: $0, dataType: field.dataType) }
    }
    return SetEnv(
        parameters: parameters,
        findSet: { id in
            if case .set(let set)? = findField(dataSource, id) { return set }
            return nil
        },
        dimension: dimension,
        aggregate: { id, aggregation in
            guard let field = findField(dataSource, id) else {
                return .failure(ParamError("field \"\(id.string)\" doesn't exist"))
            }
            let name = field.name.string
            if aggregation == .agg {
                guard case .calc(let calc) = field else {
                    return .failure(ParamError("can't AGG \"\(name)\""))
                }
                guard case .ok(let sql, _, .aggregate) = compileCalc(calc, dataSource, parameters)
                else { return .failure(ParamError("\"\(name)\" doesn't aggregate")) }
                return .success(sql)
            }
            guard aggregationFits(aggregation, field.dataType) else {
                return .failure(ParamError("can't use \(aggregation.rawValue) on \"\(name)\""))
            }
            let row: Result<String, ParamError> =
                if case .calc = field { rowSql(field) } else { dimension(id).map(\.sql) }
            return row.map { aggregateSql(aggregation, $0, dataType: field.dataType) }
        },
        formula: { formula in
            var scope = calcScope(dataSource, parameters)
            scope.readField = { inner in
                rowSql(inner).mapError { CalcSqlError($0.message) }
            }
            switch formulaToSql(formula, scope) {
            case .failed(let diagnostics):
                return .failure(
                    ParamError(diagnostics.first?.message ?? "the condition has errors"))
            case .ok(let sql, let dataType, let level):
                guard level == .aggregate || level == .constant else {
                    return .failure(
                        ParamError("the condition must aggregate, like SUM([Sales]) > 100"))
                }
                guard dataType == .boolean else {
                    return .failure(ParamError("the condition must be true or false"))
                }
                return .success(sql)
            }
        })
}

/// Step 4: computed sets. A condition or Top N set is a CTE over ctx with the members that pass;
/// the set's TRUE/FALSE test reads it with EXISTS. Runs last, so it sees every stage that reads a
/// set: columns, calcs, filters and other sets.
func placeSetCtes(_ context: inout StageContext) {
    let stages = context.stages
    let report = context.report
    let readers =
        stages.marks.select + stages.marks.having + stages.rowColumns + stages.rowJoins
        + stages.dimensionFilters + stages.fixed.map(\.sql) + stages.viewLod.map(\.sql)
        + stages.viewLodColumns + stages.final.ctes.map(\.sql) + stages.final.columns
        + stages.final.joins
    let early = stages.dataSourceFilters + stages.contextFilters
    for id in uniqueIds(early.flatMap(setCtesReadBy)) {
        let name = findField(context.dataSource, id)?.name.string ?? id.string
        report.error(
            path("filters"), "Set \"\(name)\" is computed after context filters, so it can't be one"
        )
    }

    let env = setEnv(context.dataSource, context.parameters, inline: true)
    let relation = relationBefore(stages, .fixed)
    var ctes: [Cte] = []
    var done = Set<Id>()
    // Depth first, so a set's CTE comes after the sets its condition reads
    func visit(_ id: Id, _ trail: [Id]) {
        if done.contains(id) { return }
        guard let set = env.findSet(id) else {
            report.error(JSONPath(), "Set \"\(id.string)\" doesn't exist")
            return
        }
        if trail.contains(id) {
            report.error(JSONPath(), "Set \"\(set.base.name.string)\" depends on itself")
            return
        }
        switch setCteSql(set, relation: relation, env) {
        case .failure(let error):
            report.error(JSONPath(), error.message)
            done.insert(id)
        case .success(let body):
            for inner in setCtesReadBy(body) { visit(inner, trail + [id]) }
            done.insert(id)
            ctes.append(Cte(name: quoteId(setCteName(id)), sql: body))
        }
    }
    for id in uniqueIds(readers.flatMap(setCtesReadBy)) { visit(id, []) }
    // Before the other step 4 CTEs, which may filter on a set
    context.stages.fixed.insert(contentsOf: ctes, at: 0)
}

private func uniqueIds(_ ids: [Id]) -> [Id] {
    var seen = Set<Id>()
    return ids.filter { seen.insert($0).inserted }
}
