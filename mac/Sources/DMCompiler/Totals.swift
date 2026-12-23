import DMSpec

// Step 8: grand totals, subtotals and the "Total" of an analytics reference line (port of
// src/compiler/totals.ts; architecture.md §7.5). Automatic totals re-aggregate the underlying
// rows of the marks that survived the measure filters, never the marks themselves, so AVG and
// COUNTD totals come out right. One extra query does every total the view needs:
//
//   <the marks query's CTEs>,
//   dm_survivors   AS (SELECT DISTINCT <view dims> FROM marks),
//   dm_totals_base AS (SELECT *, <dim expressions> FROM <relation before marks>),
//   dm_totals      AS (SELECT <dims>, <aggregates>, <GROUPING() bits> AS "$grouping"
//                      FROM dm_totals_base WHERE EXISTS (<row of a surviving mark>)
//                      GROUP BY GROUPING SETS (...))
//   SELECT * FROM dm_totals
//
// Each grouping set keeps some of the view's dimensions and totals over the rest.
// DMRender/Analytics/Totals.swift places the rows in the pane grid; "$grouping" says which set
// a row belongs to (GROUPING() bits, first dimension highest, 1 = totalled over).

/// The column of the totals query that says which grouping set a row belongs to
public let groupingColumn = "$grouping"

/// Step 8: the totals a view draws. `assemble` skips it: the renderer places the total rows.
public struct TotalsStep: Hashable, Sendable {
    /// Re-aggregates the rows of the surviving marks for each grouping set. `nil` when the
    /// totals come from the marks alone (Total using Sum, Average, ...).
    public var sql: String?
    /// The view's dimension columns, in the order of the GROUPING() bits
    public var dims: [String]
    /// Total lines per shelf, as the number of header levels each one keeps: 0 is the grand
    /// total, k a subtotal under level k - 1
    public var rowLevels: [Int]
    public var colLevels: [Int]

    public init(sql: String?, dims: [String], rowLevels: [Int], colLevels: [Int]) {
        self.sql = sql
        self.dims = dims
        self.rowLevels = rowLevels
        self.colLevels = colLevels
    }
}

extension QueryPlan {
    /// The totals step, when the view has one
    public var totals: TotalsStep? {
        for case .totals(let step) in post { return step }
        return nil
    }
}

/// The GROUPING() value of a row that keeps exactly `keep` of `dims`
public func groupingMask(_ dims: [String], keep: [String]) -> Int {
    var mask = 0
    for (index, dim) in dims.enumerated() where !keep.contains(dim) {
        mask += 1 << (dims.count - 1 - index)
    }
    return mask
}

/// The values an analytics item reads, when it is drawn against an axis at a scope
private func scopedValues(_ item: AnalyticsItem) -> (
    scope: AnalyticsScope, values: [AnalyticsValue]
)? {
    switch item {
    case .referenceLine(let line): return (line.placement.scope, [line.value])
    case .referenceBand(let band): return (band.placement.scope, [band.from, band.to])
    case .distributionBand(let band):
        if case .percentages(_, let of) = band.distribution { return (band.placement.scope, [of]) }
        return (band.placement.scope, [])
    case .boxPlot(let box): return (box.placement.scope, [])
    case .trendLine, .forecast, .cluster: return nil
    }
}

func planTotals(_ context: StageContext) -> TotalsStep? {
    guard let layout = context.layout else { return nil }
    let sheet = context.sheet
    let report = context.report
    let totals = sheet.totals
    let dims = context.columns.filter { $0.role == .dimension }.map(\.name)
    let pageColumns = layout.pages.map(\.column)

    // Header levels that can be totalled over. Measure Names isn't a query column, so a total
    // can only keep it, never drop it.
    func levels(_ shelf: ShelfName, grand: Bool, label: String) -> [Int] {
        let headers = shelf == .rows ? layout.rows.headers : layout.columns.headers
        if headers.isEmpty { return [] }
        var wanted: [Int] = []
        if grand { wanted.append(0) }
        let pills = sheet.pills(on: shelf)
        for (index, level) in headers.enumerated() {
            let pill = pills.first { $0.id == level.pill }
            // A subtotal on the innermost level would repeat every mark
            if pill?.subtotals == true && index < headers.count - 1 && !wanted.contains(index + 1) {
                wanted.append(index + 1)
            }
        }
        let names = headers.firstIndex { $0.column == measureNamesColumn }
        let kept = wanted.filter { names == nil || $0 > names! }
        if kept.count < wanted.count {
            report.warning(path("totals"), "\(label) can't total over Measure Names")
        }
        // Headers that are measures (a discrete measure) can't be grouped by
        let grouped = headers.allSatisfy {
            $0.column == measureNamesColumn || dims.contains($0.column)
        }
        if !grouped && !kept.isEmpty {
            report.warning(path("totals"), "\(label) need dimensions as headers")
            return []
        }
        return kept.sorted()
    }

    // Column grand totals add a row: totals over the row headers. Row grand totals add a
    // column: totals over the column headers.
    let rowLevels = levels(.rows, grand: totals.columnGrandTotals, label: "Column grand totals")
    let colLevels = levels(.columns, grand: totals.rowGrandTotals, label: "Row grand totals")
    let rowColumns = layout.rows.headers.map(\.column).filter { dims.contains($0) }
    let colColumns = layout.columns.headers.map(\.column).filter { dims.contains($0) }
    let rowDepth = layout.rows.headers.count
    let colDepth = layout.columns.headers.count
    func keepAbove(_ headers: [HeaderLevel], _ level: Int) -> [String] {
        headers.prefix(level).map(\.column)
    }

    var sets: [[String]] = []
    var analyticsSets: [[String]] = []
    func addSet(dropping drop: [String], to list: inout [[String]]) {
        let keep = dims.filter { !drop.contains($0) }
        if !list.contains(keep) { list.append(keep) }
    }
    for r in rowLevels + [rowDepth] {
        for c in colLevels + [colDepth] {
            if r == rowDepth && c == colDepth { continue }
            let keptRows = keepAbove(layout.rows.headers, r)
            let keptCols = keepAbove(layout.columns.headers, c)
            addSet(
                dropping: rowColumns.filter { !keptRows.contains($0) }
                    + colColumns.filter { !keptCols.contains($0) },
                to: &sets)
        }
    }

    // Reference lines, bands and distributions whose value is the Total of a measure
    let axisDims = (layout.rows.axes + layout.columns.axes)
        .flatMap { $0.pills.map(\.column) }
        .filter { dims.contains($0) }
    let headerColumns = rowColumns + colColumns
    func wantsTotal(_ value: AnalyticsValue) -> Bool {
        if case .measure(let measure) = value { return measure.computation == .total }
        return false
    }
    for item in sheet.analytics {
        guard let (scope, values) = scopedValues(item), values.contains(where: wantsTotal)
        else { continue }
        let keep: [String] =
            switch scope {
            case .table: pageColumns
            case .pane: pageColumns + headerColumns
            case .cell: pageColumns + headerColumns + axisDims
            }
        addSet(dropping: dims.filter { !keep.contains($0) }, to: &analyticsSets)
    }
    if sets.isEmpty && analyticsSets.isEmpty { return nil }

    // Two-pass totals (Total using Sum, Average, ...) aggregate the marks in the renderer, so
    // only the analytics totals need the query then
    var sqlSets = totals.using == .automatic ? sets : []
    for keep in analyticsSets where !sqlSets.contains(keep) { sqlSets.append(keep) }

    if !sheet.options.aggregateMeasures {
        report.warning(path("totals"), "Totals need aggregated measures")
        return nil
    }

    return TotalsStep(
        sql: sqlSets.isEmpty
            ? nil : totalsSql(context.stages, columns: context.columns, dims: dims, sets: sqlSets),
        dims: dims, rowLevels: rowLevels, colLevels: colLevels)
}

private func totalsSql(
    _ stages: QueryStages, columns: [QueryColumn], dims: [String], sets: [[String]]
) -> String {
    let dimColumns = columns.filter { $0.role == .dimension }
    // Measures the marks stage aggregates itself (not a later join)
    let measures = columns.filter {
        $0.role == .measure && $0.aggregation != nil
            && stages.marks.select.contains("\($0.sql) AS \(quoteId($0.name))")
    }
    func alias(_ name: String) -> String { quoteId("$t_" + name) }

    let survivors = Cte(
        name: "dm_survivors",
        sql: dims.isEmpty
            ? "SELECT 1 FROM marks LIMIT 1"
            : "SELECT DISTINCT \(dims.map(quoteId).joined(separator: ", ")) FROM marks")
    let baseSelect = ["*"] + dimColumns.map { "\($0.sql) AS \(alias($0.name))" }
    let totalsBase = Cte(
        name: "dm_totals_base",
        sql:
            "SELECT \(baseSelect.joined(separator: ", "))\nFROM \(relationBefore(stages, .marks))"
    )

    // GROUPING() only takes columns some set groups by. A dimension no set keeps is totalled
    // over in every row: its bit is always 1.
    let grouped = dims.filter { dim in sets.contains { $0.contains(dim) } }
    let bits = dims.enumerated().map { index, dim in
        let weight = 1 << (dims.count - 1 - index)
        return grouped.contains(dim) ? "GROUPING(\(alias(dim))) * \(weight)" : String(weight)
    }
    let select =
        dims.map { "\(grouped.contains($0) ? alias($0) : "NULL") AS \(quoteId($0))" }
        + measures.map { "\($0.sql) AS \(quoteId($0.name))" }
        + ["\(bits.isEmpty ? "0" : bits.joined(separator: " + ")) AS \(quoteId(groupingColumn))"]
    let matches =
        dims.isEmpty
        ? "TRUE"
        : dims.map { "s.\(quoteId($0)) IS NOT DISTINCT FROM b.\(alias($0))" }
            .joined(separator: " AND ")
    var totalsSelect =
        "SELECT \(select.joined(separator: ", "))\nFROM dm_totals_base AS b\n"
        + "WHERE EXISTS (SELECT 1 FROM dm_survivors AS s WHERE \(matches))"
    // Only the grand total (no dimension kept): one plain aggregate, no GROUP BY
    if !grouped.isEmpty {
        let groupingSets = sets.map { "(\($0.map(alias).joined(separator: ", ")))" }
            .joined(separator: ", ")
        totalsSelect += "\nGROUP BY GROUPING SETS (\(groupingSets))"
    }

    var copy = stages
    copy.final = FinalStage(
        ctes: [survivors, totalsBase, Cte(name: "dm_totals", sql: totalsSelect)])
    copy.orderBy = []
    let sql = renderSql(copy)
    let tail = "\nSELECT * FROM marks"
    precondition(sql.hasSuffix(tail), "Unexpected marks query shape")
    return String(sql.dropLast(tail.count)) + "\nSELECT * FROM dm_totals"
}
