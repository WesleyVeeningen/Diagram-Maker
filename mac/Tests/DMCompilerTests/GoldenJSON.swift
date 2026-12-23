import DMCore
import DMShowMe
import DMSpec

@testable import DMCompiler

// The compiler's results as the JSON the web exporter writes (`plain(result)` in
// scripts/golden/pipeline.ts), so a Swift result is compared to a golden by value. A key the web
// leaves undefined is left out here too.

private func obj(_ pairs: KeyValuePairs<String, JSONValue?>) -> JSONValue {
    var record = OrderedRecord<JSONValue>()
    for (key, value) in pairs {
        if let value { record[key] = value }
    }
    return .object(record)
}

private func str(_ value: String) -> JSONValue { .string(value) }
private func num(_ value: Int) -> JSONValue { .number(Double(value)) }
private func list<T>(_ items: [T], _ make: (T) -> JSONValue) -> JSONValue {
    .array(items.map(make))
}

private func pathJSON(_ path: JSONPath) -> JSONValue {
    .array(
        path.steps.map { step in
            switch step {
            case .key(let key): .string(key)
            case .index(let index): .number(Double(index))
            }
        })
}

func diagnosticJSON(_ diagnostic: Diagnostic) -> JSONValue {
    obj([
        "severity": str(diagnostic.severity.rawValue), "message": str(diagnostic.message),
        "path": pathJSON(diagnostic.path),
    ])
}

private func algebraJSON(_ expr: AlgebraExpr) -> JSONValue {
    switch expr {
    case .empty: obj(["op": str("empty")])
    case .field(let pill, let type, let caption):
        obj(
            [
                "op": str("field"), "pill": .string(pill), "type": str(type.rawValue),
                "caption": str(caption),
            ])
    case .combined(let op, let terms):
        obj(["op": str(op.rawValue), "terms": list(terms, algebraJSON)])
    }
}

private func columnJSON(_ column: QueryColumn) -> JSONValue {
    obj([
        "name": str(column.name), "role": column.role.json, "sql": str(column.sql),
        "field": .string(column.field), "date": column.date?.json,
        "aggregation": column.aggregation?.json, "dataType": column.dataType.json,
        "caption": str(column.caption), "pills": list(column.pills) { .string($0) },
    ])
}

private func memberJSON(_ member: MeasureValuesMember) -> JSONValue {
    obj(
        [
            "pill": .string(member.pill), "column": str(member.column),
            "caption": str(member.caption),
        ])
}

private func headerJSON(_ level: HeaderLevel) -> JSONValue {
    obj([
        "pill": .string(level.pill), "column": str(level.column), "caption": str(level.caption),
        "join": str(level.join.rawValue), "direction": level.direction.json,
        "order": level.order.map { list($0) { $0.json } },
        "sortColumn": level.sortColumn.map(str), "sortNested": level.sortNested.map { .bool($0) },
        "members": level.members.map { list($0) { $0.json } },
    ])
}

private func shelfJSON(_ shelf: ShelfLayout) -> JSONValue {
    obj([
        "algebra": str(shelf.algebra), "headers": list(shelf.headers, headerJSON),
        "axes": list(shelf.axes) { slot in
            obj([
                "pills": list(slot.pills) { pill in
                    obj([
                        "pill": .string(pill.pill), "column": str(pill.column),
                        "caption": str(pill.caption), "layer": .string(pill.layer),
                        "includeZero": .bool(pill.includeZero),
                    ])
                },
                "synchronized": .bool(slot.synchronized),
            ])
        },
    ])
}

private func refJSON(_ ref: EncodingRef) -> JSONValue {
    obj([
        "pill": .string(ref.pill), "column": str(ref.column), "caption": str(ref.caption),
        "kind": ref.kind.json,
    ])
}

private func layerJSON(_ layer: LayerLayout) -> JSONValue {
    let encodings = layer.encodings
    return obj([
        "id": .string(layer.id), "markType": str(layer.markType.rawValue),
        "automatic": .bool(layer.automatic), "stacked": .bool(layer.stacked),
        "encodings": obj([
            "color": encodings.color.map(refJSON), "size": encodings.size.map(refJSON),
            "shape": encodings.shape.map(refJSON), "path": encodings.path.map(refJSON),
            "angle": encodings.angle.map(refJSON), "label": list(encodings.label, refJSON),
            "detail": list(encodings.detail, refJSON), "tooltip": list(encodings.tooltip, refJSON),
        ]),
    ])
}

func paneLayoutJSON(_ layout: PaneLayout) -> JSONValue {
    obj([
        "columns": shelfJSON(layout.columns), "rows": shelfJSON(layout.rows),
        "pages": list(layout.pages, headerJSON), "layers": list(layout.layers, layerJSON),
        "measureValues": layout.measureValues.map { list($0, memberJSON) },
    ])
}

private func markBoundJSON(_ bound: MarkBound?) -> JSONValue? {
    switch bound {
    case nil: nil
    case .number(let value)?: .number(value)
    case .text(let text)?: str(text)
    }
}

private func markTestJSON(_ test: MarkTest) -> JSONValue {
    switch test {
    case .list(let values, let exclude):
        obj(["kind": str("list"), "values": .array(values.map(\.json)), "exclude": .bool(exclude)])
    case .range(let min, let max, let before, let includeNull):
        obj([
            "kind": str("range"), "min": markBoundJSON(min), "max": markBoundJSON(max),
            "before": before.map(str), "includeNull": .bool(includeNull),
        ])
    case .special(let keep):
        obj(["kind": str("special"), "keep": keep.json])
    case .wildcard(let mode, let pattern, let exclude):
        obj([
            "kind": str("wildcard"), "mode": mode.json, "pattern": .string(pattern),
            "exclude": .bool(exclude),
        ])
    }
}

func planJSON(_ plan: QueryPlan) -> JSONValue {
    obj([
        "algebra": obj(["x": algebraJSON(plan.x), "y": algebraJSON(plan.y)]),
        "lod": list(plan.lod, str), "columns": list(plan.columns, columnJSON),
        "post": list(plan.post) { step in
            switch step {
            case .unpivotMeasureValues(let measures):
                obj(["kind": str("unpivotMeasureValues"), "measures": list(measures, memberJSON)])
            case .tableCalcFilter(let filter, let column, let keep):
                obj([
                    "kind": str("tableCalcFilter"), "filter": .string(filter),
                    "column": str(column), "keep": markTestJSON(keep),
                ])
            case .totals(let step):
                obj([
                    "kind": str("totals"), "sql": step.sql.map(str) ?? .null,
                    "dims": list(step.dims, str),
                    "rowLevels": list(step.rowLevels) { .number(Double($0)) },
                    "colLevels": list(step.colLevels) { .number(Double($0)) },
                ])
            }
        },
    ])
}

func compileResultJSON(_ result: CompileResult) -> JSONValue {
    switch result {
    case .failed(let diagnostics):
        return obj(["ok": .bool(false), "diagnostics": list(diagnostics, diagnosticJSON)])
    case .ok(let view):
        return obj([
            "ok": .bool(true), "sql": view.sql.map(str) ?? .null,
            "paneLayout": paneLayoutJSON(view.paneLayout), "plan": planJSON(view.plan),
            "diagnostics": list(view.diagnostics, diagnosticJSON),
        ])
    }
}

// MARK: - assemble

private func headerNodeJSON(_ node: HeaderNode) -> JSONValue {
    obj([
        "value": node.value.json, "level": num(node.level), "start": num(node.start),
        "span": num(node.span), "children": list(node.children, headerNodeJSON),
    ])
}

private func lineJSON(_ line: PaneLine) -> JSONValue {
    obj(["tuple": list(line.tuple) { $0.json }, "slot": line.slot.map(num)])
}

private func axisJSON(_ axis: Axis) -> JSONValue {
    let domain: JSONValue =
        switch axis.domain {
        case nil: .null
        case .numeric(let low, let high): .array([.number(low), .number(high)])
        case .text(let low, let high): .array([.string(low), .string(high)])
        }
    return obj([
        "id": str(axis.id), "orientation": str(axis.orientation.rawValue),
        "pill": .string(axis.pill), "column": str(axis.column), "caption": str(axis.caption),
        "side": str(axis.side.rawValue), "domain": domain,
    ])
}

/// The marks as row objects, columns in table order
func marksJSON(_ table: MarkTable) -> JSONValue {
    .array(
        (0..<table.rowCount).map { row in
            var record = OrderedRecord<JSONValue>()
            for column in table.columns { record[column.name] = column.scalar(at: row).json }
            return .object(record)
        })
}

func gridJSON(_ grid: PaneGrid) -> JSONValue {
    obj([
        "pages": list(grid.pages) { tuple in list(tuple) { $0.json } }, "page": num(grid.page),
        "marks": marksJSON(grid.marks), "rowHeaders": list(grid.rowHeaders, headerNodeJSON),
        "colHeaders": list(grid.colHeaders, headerNodeJSON), "rows": list(grid.rows, lineJSON),
        "cols": list(grid.cols, lineJSON),
        "panes": list(grid.panes) { pane in
            obj([
                "row": num(pane.row), "col": num(pane.col), "marks": list(pane.marks, num),
                "xAxes": list(pane.xAxes, str), "yAxes": list(pane.yAxes, str),
            ])
        },
        "axes": list(grid.axes, axisJSON), "warnings": list(grid.warnings, diagnosticJSON),
    ])
}

/// Result rows (golden `rows`: objects keyed by column name) as a columnar table. A column's
/// type is the type of its values; a column of only nulls reads as numbers.
func markTable(fromRows rows: [JSONValue], columns names: [String]) throws -> MarkTable {
    var columns: [ResultColumn] = []
    for name in names {
        var numbers: [Double] = []
        var texts: [String] = []
        var flags: [Bool] = []
        var kind: String?
        for row in rows {
            let value = row[name] ?? .null
            flags.append(value != .null)
            switch value {
            case .null:
                numbers.append(0)
                texts.append("")
            case .number(let number):
                kind = kind ?? "number"
                numbers.append(number)
                texts.append("")
            case .string(let text):
                kind = kind ?? "text"
                texts.append(text.string)
                numbers.append(0)
            default:
                throw GoldenError("Column \(name) holds \(value.kind)")
            }
        }
        let valid = flags.contains(false) ? flags : nil
        columns.append(
            ResultColumn(
                name: name, data: kind == "text" ? .text(texts) : .number(numbers), valid: valid))
    }
    return MarkTable(columns: columns, rowCount: rows.count)
}

struct GoldenError: Error, CustomStringConvertible {
    var description: String
    init(_ description: String) { self.description = description }
}

// MARK: - Comparing

/// Whitespace normalised, so layout can never be what fails a SQL comparison
func normalizedSQL(_ sql: String) -> String {
    sql.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}

/// Where two JSON values first differ, or nil when they are equal. Numbers are equal within
/// `tolerance`.
func firstDifference(
    _ actual: JSONValue, _ expected: JSONValue, tolerance: Double = 0, at path: String = ""
) -> String? {
    switch (actual, expected) {
    case (.number(let a), .number(let b)):
        return abs(a - b) <= tolerance || a == b ? nil : "\(path): \(a) != \(b)"
    case (.array(let a), .array(let b)):
        if a.count != b.count { return "\(path): \(a.count) items != \(b.count) items" }
        for index in a.indices {
            if let difference = firstDifference(
                a[index], b[index], tolerance: tolerance, at: "\(path)[\(index)]")
            {
                return difference
            }
        }
        return nil
    case (.object(let a), .object(let b)):
        for entry in a.entries where b[entry.key] == nil {
            return "\(path): unexpected key \(entry.key.string)"
        }
        for entry in b.entries {
            guard let value = a[entry.key] else {
                return "\(path): missing key \(entry.key.string)"
            }
            if let difference = firstDifference(
                value, entry.value, tolerance: tolerance, at: "\(path).\(entry.key.string)")
            {
                return difference
            }
        }
        return nil
    default:
        return actual == expected ? nil : "\(path): \(actual) != \(expected)"
    }
}
