import DMCore
import DMSpec

// Sorting the members of a header (Rows, Columns, Pages; port of the order half of
// src/compiler/filters/sorting.ts):
// - data source order and alphabetic: by value, ascending or descending
// - manual: the listed members first, in that order, then the rest ascending
// - field: by an aggregate over the whole view (#93)
// - nested: by that aggregate inside each outer header, so every pane sorts on its own (#93)
//
// A field sort needs each member's value. It is a CTE over dimf (so it sees the context and
// dimension filters), read back into the marks as a column "s0", "s1", ... that `assemble` sorts
// the headers by. `planSort` collects the requests while the shelves are laid out and `addSorts`
// builds their CTEs once every filter is in place.

struct SortRequest {
    var level: HeaderLevel
    /// Header levels outside this one, for a nested sort
    var outer: [HeaderLevel]
    var field: FieldId
    var aggregation: Aggregation
    var path: JSONPath
}

/// Sets the order of one header level from its pill's sort. Field and nested sorts are
/// collected, so `addSorts` can build their CTEs once every filter is in place.
func planSort(
    _ level: inout HeaderLevel, _ resolved: ResolvedPill, outer: [HeaderLevel],
    dataSource: DataSource, requests: inout [SortRequest], path: JSONPath, report: Report
) {
    let pill = resolved.pill
    guard let sort = pill.sort else { return }

    let fieldSort: FieldSort
    let nested: Bool
    switch sort {
    case .dataSource:
        return
    case .alphabetic(let direction):
        level.direction = direction
        return
    case .manual(let values):
        level.order = values
        return
    case .field(let value):
        fieldSort = value
        nested = false
    case .nested(let value):
        fieldSort = value
        nested = true
    }

    // Measure Names keeps the order of the Measure Values shelf
    if pill.field == GeneratedField.measureNames {
        report.warning(path.appending("sort"), "Measure Names can only be sorted by hand")
        return
    }
    // A discrete measure header has no row value to group the sort by
    if resolved.role != .dimension {
        report.warning(path.appending("sort"), "Only dimensions can be sorted by a field")
        return
    }
    if findField(dataSource, fieldSort.field) == nil {
        report.error(
            path.appending("sort"), "Sort field \"\(fieldSort.field.string)\" doesn't exist")
        return
    }
    level.direction = fieldSort.direction
    level.sortColumn = "s\(requests.count)"
    if nested && !outer.isEmpty { level.sortNested = true }
    requests.append(
        SortRequest(
            level: level, outer: outer, field: fieldSort.field,
            aggregation: fieldSort.aggregation, path: path.appending("sort")))
}

/// The CTEs behind field sorts, and their value columns in the marks
func addSorts(_ context: inout StageContext) {
    let input = relationBefore(context.stages, .viewLod)

    for (index, request) in context.sorts.enumerated() {
        let level = request.level
        // The header columns the value is keyed on. Only dimensions key the CTE (`planSort`
        // makes sure this level is one); Measure Names isn't in the query.
        let keyLevels = level.sortNested == true ? request.outer + [level] : [level]
        let keys = keyLevels.compactMap { keyLevel in
            context.columns.first { $0.name == keyLevel.column && $0.role == .dimension }
        }

        guard let field = findField(context.dataSource, request.field),
            let value = fieldSql(
                field, context.dataSource, path: request.path, report: context.report,
                parameters: context.parameters),
            !keys.isEmpty
        else { continue }
        let aggregation = request.aggregation
        guard aggregationFits(aggregation, field.dataType) else {
            context.report.error(
                request.path, "Can't sort by \(aggregation.rawValue) of \"\(field.name.string)\"")
            continue
        }

        let name = "sort_\(index)"
        let keySelect = keys.enumerated().map { "\($1.sql) AS \"$key\($0)\"" }.joined(
            separator: ", ")
        let total = aggregateSql(aggregation, value, dataType: field.dataType)
        context.stages.viewLod.append(
            Cte(
                name: name,
                sql: "SELECT \(keySelect), \(total) AS \"$value\"\nFROM \(input)\nGROUP BY ALL"))

        // Looked up per mark. The value only depends on the header, so grouping by it is safe.
        let match = keys.enumerated().map {
            "\(name).\"$key\($0)\" IS NOT DISTINCT FROM \($1.sql)"
        }.joined(separator: " AND ")
        let column = quoteId(level.sortColumn ?? "s\(index)")
        context.stages.marks.select.append(
            "(SELECT \(name).\"$value\" FROM \(name) WHERE \(match)) AS \(column)")
    }
}

/// A manual sort member as a literal. One that isn't a valid date just never matches.
private func orderLiteral(_ value: Scalar, _ dataType: DataType?) -> String {
    (try? literal(value, dataType: dataType)) ?? "NULL"
}

/// ORDER BY for the marks: headers in display order (pages, rows, columns), then the other
/// dimensions, so marks come back in a stable order. Nulls sort last, like Tableau.
func sortTerms(_ headers: [HeaderLevel], lod: [String], columns: [QueryColumn]) -> [String] {
    var seen = Set<String>()
    var terms: [String] = []
    func add(_ column: String, _ direction: SortDirection) {
        if seen.contains(column) || column.hasPrefix("$") { return }
        seen.insert(column)
        terms.append("\(quoteId(column)) \(direction.rawValue.uppercased()) NULLS LAST")
    }

    for level in headers {
        if seen.contains(level.column) || level.column.hasPrefix("$") { continue }
        if let order = level.order, !order.isEmpty {
            // Listed members by their position, the rest after them
            let dataType = columns.first { $0.name == level.column }?.dataType
            let whens = order.enumerated().map { index, value in
                let test =
                    "\(quoteId(level.column)) IS NOT DISTINCT FROM \(orderLiteral(value, dataType))"
                return "WHEN \(test) THEN \(index)"
            }.joined(separator: " ")
            terms.append("CASE \(whens) ELSE \(order.count) END ASC")
        }
        if let sortColumn = level.sortColumn { add(sortColumn, level.direction) }
        add(level.column, level.sortColumn != nil ? .asc : level.direction)
    }
    for column in lod { add(column, .asc) }
    return terms
}
