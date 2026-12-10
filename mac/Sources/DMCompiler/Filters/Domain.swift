import DMCore
import DMSpec

// The values a filter card offers (port of `domainQuery` in src/ui/filters/domain.ts, as the
// compiler's `compileDomainQuery`): the members of a list, or the bounds of a slider. How much of
// the rest of the sheet the values respect is the card's "relevance":
//
//   all       every value in the data source, after its data source filters
//   context   what the context filters leave
//   relevant  what the context and dimension filters leave (Tableau's "only relevant values")
//
// An aggregate's bounds always come from the view's own marks, so a SUM(Sales) slider spans the
// bars you can see.

public enum DomainNeed: Sendable {
    /// A checkbox list
    case members
    /// A slider
    case range
}

public enum DomainRelevance: Sendable {
    case all, context, relevant
}

public struct DomainQuery: Hashable, Sendable {
    public var need: DomainNeed
    /// Members come back as one `value` column, a range as `min` and `max`
    public var sql: String
}

/// More members than this is a wildcard or a condition job, not a checkbox list
public let maxDomainMembers = 1000

/// The query behind a filter card's control. `nil` when its field can't be read (a calc that
/// doesn't compile yet, say), so the card shows the condition as text.
public func compileDomainQuery(
    _ sheet: Sheet, _ dataSource: DataSource, filter: Filter, need: DomainNeed,
    relevance: DomainRelevance = .all, options: CompileOptions = .init()
) -> DomainQuery? {
    guard findField(dataSource, filter.field) != nil else { return nil }

    if need == .range, let aggregation = filter.aggregation {
        return aggregateRange(sheet, dataSource, filter, aggregation, options)
    }

    // The other filters, as far as the relevance lets them in. This filter never filters itself.
    var scoped = sheet
    scoped.filters = sheet.filters.filter { other in
        guard other.id != filter.id else { return false }
        switch (relevance, other.stage) {
        case (.all, _): return false
        case (.context, .context): return true
        case (.relevant, .context), (.relevant, .dimension): return true
        default: return false
        }
    }

    let report = Report()
    let env = FilterEnv(dataSource: dataSource, options: options, report: report)
    guard let expression = fieldExpression(filter.field, filter.date, env, path("filter")) else {
        return nil
    }

    var context = StageContext(
        sheet: scoped, dataSource: dataSource, parameters: options.parameters, options: options,
        stages: QueryStages(source: options.source ?? "dsv_\(dataSource.id.string)"),
        columns: [], post: [], sorts: [], report: report)
    placeDataSourceFilters(&context)
    placeSheetFilters(&context)
    placeMemberFilters(&context)
    guard !report.hasErrors else { return nil }

    context.stages.marks.select = ["\(expression.sql) AS \"value\""]
    context.stages.marks.groupBy = false
    let rows = renderSql(context.stages)

    switch need {
    case .members:
        return DomainQuery(
            need: .members,
            sql:
                "SELECT DISTINCT \"value\" FROM (\(rows))\nORDER BY \"value\" ASC NULLS LAST LIMIT \(maxDomainMembers + 1)"
        )
    case .range:
        return DomainQuery(
            need: .range,
            sql: "SELECT MIN(\"value\") AS \"min\", MAX(\"value\") AS \"max\" FROM (\(rows))")
    }
}

/// The view without this filter, with the aggregate as an extra column
private func aggregateRange(
    _ sheet: Sheet, _ dataSource: DataSource, _ filter: Filter, _ aggregation: Aggregation,
    _ options: CompileOptions
) -> DomainQuery? {
    let probe = Id("filter-domain")
    var probed = sheet
    probed.filters = sheet.filters.filter { $0.id != filter.id }
    probed.layers[0].encodings.tooltip.append(
        Pill(id: probe, field: filter.field, role: .measure, aggregation: aggregation))

    guard let view = compile(probed, dataSource, options: options).view, let sql = view.sql,
        let column = view.plan.columns.first(where: { $0.pills.contains(probe) })
    else { return nil }
    let name = quoteId(column.name)
    return DomainQuery(
        need: .range,
        sql: "SELECT MIN(\(name)) AS \"min\", MAX(\(name)) AS \"max\" FROM (\(sql))")
}
