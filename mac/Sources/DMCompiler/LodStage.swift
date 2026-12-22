import DMCalc
import DMSpec

// The compiler's side of LODs (port of `lodContext` in src/compiler/extensions.ts): hands the
// planner in DMCalc/LOD what it reads of the stages, and puts what it planned back into them.
// `addRowCalcs` and `addViewLod` (Extensions.swift) each call one of these.

/// The planner of this query, made when the first LOD hook runs. Step 4 reads from `ctx`, which
/// no stage before it changes.
private func planner(_ context: inout StageContext) -> LodPlanner {
    if let planner = context.lodPlanner { return planner }
    let planner = LodPlanner(
        scope: calcScope(context.dataSource, context.parameters),
        fixedRelation: relationBefore(context.stages, .fixed))
    context.lodPlanner = planner
    return planner
}

private func lodContext(_ context: StageContext) -> LodStageContext {
    let stages = context.stages
    return LodStageContext(
        sheet: context.sheet, dataSource: context.dataSource, rowColumns: stages.rowColumns,
        dimensionFilters: stages.dimensionFilters, marksSelect: stages.marks.select,
        marksHaving: stages.marks.having, orderBy: stages.orderBy,
        columns: context.columns.map {
            LodColumn(
                name: $0.name, role: $0.role, sql: $0.sql, field: $0.field,
                aggregation: $0.aggregation, date: $0.date, pills: $0.pills)
        },
        sorts: context.sorts.map { LodSort(field: $0.field, path: $0.path) })
}

/// What the planner added goes into the stages. The view CTEs wait for `addViewLodStage`, which
/// knows their input once the rows stage is final.
private func takeFixed(_ context: inout StageContext, _ planner: LodPlanner) -> LodOutput {
    let output = planner.takeOutput()
    context.stages.fixed.append(contentsOf: output.fixed.map { Cte(name: $0.name, sql: $0.sql) })
    context.stages.rowColumns.append(contentsOf: output.rowColumns)
    context.stages.rowJoins.append(contentsOf: output.rowJoins)
    return output
}

private func report(_ problems: [LodProblem], _ report: Report) {
    for problem in problems { report.error(problem.path, problem.message) }
}

/// Step 4: every FIXED the query reads becomes a CTE over ctx joined into rows. It needs the row
/// calcs in place to see which ones read a FIXED.
func addFixedLodStage(_ context: inout StageContext) {
    let planner = planner(&context)
    var lod = lodContext(context)
    addFixedLods(&lod, planner)
    _ = takeFixed(&context, planner)
    report(lod.problems, context.report)
}

/// Step 6: every measure that reads an INCLUDE or EXCLUDE is computed in a CTE over dimf and
/// looked up per mark
func addViewLodStage(_ context: inout StageContext) {
    let planner = planner(&context)
    var lod = lodContext(context)
    addViewLods(&lod, planner)
    context.stages.marks.select = lod.marksSelect
    for column in lod.columns {
        if let index = context.columns.firstIndex(where: { $0.name == column.name }) {
            context.columns[index].sql = column.sql
        }
    }

    // A FIXED an INCLUDE reads joins into rows, which changes what the view CTEs read from
    var output = takeFixed(&context, planner)
    output.pointViewLods(at: relationBefore(context.stages, .viewLod))
    context.stages.viewLod.append(
        contentsOf: output.viewLod.map { Cte(name: $0.name, sql: $0.sql) })
    report(lod.problems, context.report)
}
