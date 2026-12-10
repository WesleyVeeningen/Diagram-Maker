// The fixed chain of CTE stages the marks query is built from (architecture.md §6; port of
// src/compiler/stages.ts):
//
//   source → dsf → ctx → step 4 CTEs → rows → dimf → step 6 CTEs → marks
//
// Each stage has one owner. This module fills `marks` only. The others are extension points:
// later issues fill in their own stage and never reorder the chain. Stages with nothing in them
// are left out of the SQL, so simple sheets get simple SQL.

/// A named CTE, like `lod_fixed_1 AS (...)`. Its SQL reads from `relationBefore` of the stage it
/// belongs to.
public struct Cte: Hashable, Sendable {
    public var name: String
    public var sql: String

    public init(name: String, sql: String) {
        self.name = name
        self.sql = sql
    }
}

public struct FinalStage: Hashable, Sendable {
    public var ctes: [Cte] = []
    public var columns: [String] = []
    public var joins: [String] = []
}

public struct MarksStage: Hashable, Sendable {
    public var select: [String] = []
    /// False when measures are disaggregated: one mark per row
    public var groupBy = true
    public var having: [String] = []
}

public struct QueryStages: Hashable, Sendable {
    /// The data source view (step 1, extract filters, already ran when it was loaded)
    public var source: String
    /// Step 2: data source filters, WHERE over the source (#93)
    public var dataSourceFilters: [String] = []
    /// Step 3: context filters, WHERE over dsf (#93)
    public var contextFilters: [String] = []
    /// Step 4: FIXED LODs (#107), computed sets (#108) and Top N (#93), each a CTE over ctx
    public var fixed: [Cte] = []
    /// Row-level calcs (#98) and joined FIXED results (#107), added to every row
    public var rowColumns: [String] = []
    public var rowJoins: [String] = []
    /// Step 5: dimension filters, WHERE over rows (#93)
    public var dimensionFilters: [String] = []
    /// Step 6: INCLUDE / EXCLUDE LODs (#107), CTEs over dimf joined into marks
    public var viewLod: [Cte] = []
    public var viewLodColumns: [String] = []
    public var viewLodJoins: [String] = []
    /// Step 7: aggregate to the view's level of detail, measure filters (#93)
    public var marks = MarksStage()
    /// Step 8: CTEs over the marks, LEFT JOINed into the final SELECT. TOTAL() of a table calc
    /// (#106) re-aggregates the rows of the surviving marks per partition here.
    public var final = FinalStage()
    public var orderBy: [String] = []

    public init(source: String) {
        self.source = source
    }
}

public enum StageName: Sendable {
    case dsf, ctx, fixed, rows, dimf, viewLod, marks
}

private func hasRowStage(_ stages: QueryStages) -> Bool {
    !stages.rowColumns.isEmpty || !stages.rowJoins.isEmpty
}

private func hasViewLod(_ stages: QueryStages) -> Bool {
    !stages.viewLodColumns.isEmpty || !stages.viewLodJoins.isEmpty
}

/// The relation a stage reads from: the closest stage before it that isn't empty. Step 4 CTEs
/// read from ctx, step 6 CTEs from dimf (or whatever stands in for them).
public func relationBefore(_ stages: QueryStages, _ stage: StageName) -> String {
    let chain: [(name: StageName, label: String, present: Bool)] = [
        (.dsf, "dsf", !stages.dataSourceFilters.isEmpty),
        (.ctx, "ctx", !stages.contextFilters.isEmpty),
        (.fixed, "fixed", false),
        (.rows, "rows", hasRowStage(stages)),
        (.dimf, "dimf", !stages.dimensionFilters.isEmpty),
        (.viewLod, "viewLod", false),
        (.marks, "marks", true),
    ]

    var relation = quoteId(stages.source)
    for link in chain {
        if link.name == stage { return relation }
        if link.present { relation = link.label }
    }
    return relation
}

private func whereClause(_ predicates: [String]) -> String {
    predicates.map { "(\($0))" }.joined(separator: " AND ")
}

/// Indent every line of a CTE body
private func indent(_ sql: String) -> String {
    sql.split(separator: "\n", omittingEmptySubsequences: false)
        .map { "    \($0)" }
        .joined(separator: "\n")
}

/// The full query: a WITH chain of the stages that are in use, then the marks
public func renderSql(_ stages: QueryStages) -> String {
    var ctes: [Cte] = []

    if !stages.dataSourceFilters.isEmpty {
        ctes.append(
            Cte(
                name: "dsf",
                sql:
                    "SELECT * FROM \(relationBefore(stages, .dsf))\nWHERE \(whereClause(stages.dataSourceFilters))"
            ))
    }
    if !stages.contextFilters.isEmpty {
        ctes.append(
            Cte(
                name: "ctx",
                sql:
                    "SELECT * FROM \(relationBefore(stages, .ctx))\nWHERE \(whereClause(stages.contextFilters))"
            ))
    }
    ctes.append(contentsOf: stages.fixed)
    if hasRowStage(stages) {
        let input = relationBefore(stages, .rows)
        let columns = (["\(input).*"] + stages.rowColumns).joined(separator: ", ")
        let joins = stages.rowJoins.map { "\n\($0)" }.joined()
        ctes.append(Cte(name: "rows", sql: "SELECT \(columns)\nFROM \(input)\(joins)"))
    }
    if !stages.dimensionFilters.isEmpty {
        ctes.append(
            Cte(
                name: "dimf",
                sql:
                    "SELECT * FROM \(relationBefore(stages, .dimf))\nWHERE \(whereClause(stages.dimensionFilters))"
            ))
    }
    ctes.append(contentsOf: stages.viewLod)

    // Step 7. With a view-level LOD joined in, the measure filters must see the joined values, so
    // they move from HAVING to a WHERE after the join (architecture.md §6).
    let marks = stages.marks
    let viewLod = hasViewLod(stages)
    var marksSql =
        "SELECT \(marks.select.joined(separator: ", "))\nFROM \(relationBefore(stages, .marks))"
    if marks.groupBy && !marks.select.isEmpty { marksSql += "\nGROUP BY ALL" }
    if !marks.having.isEmpty && !viewLod { marksSql += "\nHAVING \(whereClause(marks.having))" }

    if viewLod {
        ctes.append(Cte(name: "marks_base", sql: marksSql))
        let columns = (["marks_base.*"] + stages.viewLodColumns).joined(separator: ", ")
        let joins = stages.viewLodJoins.map { "\n\($0)" }.joined()
        var joined = "SELECT \(columns)\nFROM marks_base\(joins)"
        if !marks.having.isEmpty { joined += "\nWHERE \(whereClause(marks.having))" }
        ctes.append(Cte(name: "marks", sql: joined))
    } else {
        ctes.append(Cte(name: "marks", sql: marksSql))
    }

    ctes.append(contentsOf: stages.final.ctes)

    let withClause = ctes.map { "\($0.name) AS (\n\(indent($0.sql))\n)" }.joined(separator: ",\n")
    let final = stages.final
    let select =
        if !final.columns.isEmpty || !final.joins.isEmpty {
            "SELECT \((["marks.*"] + final.columns).joined(separator: ", "))\nFROM marks\(final.joins.map { "\n\($0)" }.joined())"
        } else {
            "SELECT * FROM marks"
        }
    var sql = "WITH\n\(withClause)\n\(select)"
    if !stages.orderBy.isEmpty { sql += "\nORDER BY \(stages.orderBy.joined(separator: ", "))" }
    return sql
}
