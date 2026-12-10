import DMCompiler
import DMCore
import DMSpec
import Foundation

// The adapter from the compiler's output (`compile()` gives a `CompiledView`, `assemble()` a
// `PaneGrid`) to the renderer's input. A port of src/render/compiled.ts. It is the one place
// that knows the difference between the two shapes. The compiler also has types named `Axis`,
// `Pane`, `HeaderNode` and `PaneLayout`; inside this module those names are the renderer's,
// and the compiler's are written `DMCompiler.X`.

public struct RenderInput: Sendable {
    public var layout: PaneLayout
    public var rows: [Row]
    public var encoding: RenderEncoding

    public init(layout: PaneLayout, rows: [Row], encoding: RenderEncoding) {
        self.layout = layout
        self.rows = rows
        self.encoding = encoding
    }
}

/// The rows of a query result as the renderer reads them: one dictionary per mark
public func renderRows(_ table: MarkTable) -> [Row] {
    var out: [Row] = []
    out.reserveCapacity(table.rowCount)
    for i in 0..<table.rowCount {
        var row: Row = [:]
        row.reserveCapacity(table.columns.count)
        for column in table.columns { row[column.name] = column.scalar(at: i) }
        out.append(row)
    }
    return out
}

/// Mark types the renderer doesn't draw yet fall back to the nearest one it does
func renderMarkType(_ name: String) -> RenderMarkType {
    switch name {
    case "bar", "gantt": return .bar
    case "line": return .line
    case "area", "polygon": return .area
    case "square": return .square
    case "circle", "map", "pie": return .circle
    case "shape": return .shape
    default: return .text
    }
}

/// How a query column is written when the compiler knows better than the renderer's default. A
/// date part is a whole number (YEAR 2023, MONTH 7), never 2,023. An aggregation that keeps a
/// part's values as they are (MAX(YEAR(Order Date)) is a year) keeps the format.
func columnFormat(_ column: QueryColumn) -> ValueFormat? {
    guard case .part? = column.date else { return nil }
    switch column.aggregation {
    case nil, .min?, .max?, .attr?: return .integer
    default: return nil
    }
}

/// Renderer input for one Marks card of an assembled grid. Dual axes and several cards draw only
/// `layerIndex` for now (the secondary axis is a follow-up).
public func renderInput(
    grid: DMCompiler.PaneGrid, view: CompiledView, layerIndex: Int = 0
) -> RenderInput {
    let compiled = view.paneLayout
    var formats: [String: ValueFormat] = [:]
    for column in view.plan.columns {
        if let format = columnFormat(column) { formats[column.name] = format }
    }
    var fields: [String: FieldInfo] = [:]
    func caption(_ column: String, _ label: String) {
        if fields[column] == nil {
            fields[column] = FieldInfo(label: label, format: formats[column])
        }
    }
    var memberCaption: [JSString: String] = [:]
    for member in compiled.measureValues ?? [] where memberCaption[member.pill] == nil {
        memberCaption[member.pill] = member.caption
    }

    func headers(_ nodes: [DMCompiler.HeaderNode], _ levels: [HeaderLevel]) -> [HeaderNode] {
        nodes.map { n in
            let level = levels[n.level]
            caption(level.column, level.caption)
            var label: String?
            if case .string(let text) = n.value { label = memberCaption[text] }
            return HeaderNode(
                field: level.column, value: n.value, label: label,
                // A leaf covers one pane line per axis slot (concatenated measures)
                span: n.children.isEmpty && n.span != 1 ? n.span : nil,
                children: headers(n.children, levels))
        }
    }

    var axes: [Axis] = []
    for a in grid.axes where a.side == .primary {
        caption(a.column, a.caption)
        let domain: Axis.Domain
        switch a.domain {
        // No domain means no numbers to draw: a unit axis keeps the frame.
        case nil: domain = .numbers(0, 1)
        case .numeric(let lo, let hi)?: domain = .numbers(lo, hi)
        case .text(let lo, let hi)?: domain = .dates(lo.string, hi.string)
        }
        let orientation: Axis.Orientation = a.orientation == .x ? .x : .y
        axes.append(
            Axis(
                id: a.id, field: a.column, orientation: orientation, domain: domain,
                sharedBy: orientation == .x ? .column : .row))
    }

    let layout = PaneLayout(
        rowHeaders: headers(grid.rowHeaders, compiled.rows.headers),
        colHeaders: headers(grid.colHeaders, compiled.columns.headers),
        panes: grid.panes.map { p in
            Pane(
                row: p.row, col: p.col, marks: p.marks.map { UInt32($0) }, xAxis: p.xAxes.first,
                yAxis: p.yAxes.first, layer: 0)
        },
        axes: axes)

    let layer = layerIndex < compiled.layers.count ? compiled.layers[layerIndex] : nil
    let enc = layer?.encodings
    func ref(_ r: EncodingRef) -> String {
        caption(r.column, r.caption)
        return r.column
    }
    func kind(_ k: DMSpec.Kind) -> ColorEncoding.Kind { k == .discrete ? .discrete : .continuous }
    let encoding = RenderEncoding(
        markType: layer.map { renderMarkType($0.markType.rawValue) } ?? .text,
        color: enc?.color.map { ColorEncoding(field: ref($0), type: kind($0.kind)) },
        size: enc?.size.map { SizeEncoding(field: ref($0), type: kind($0.kind)) },
        shape: enc?.shape.map { ShapeEncoding(field: ref($0)) },
        label: (enc?.label ?? []).map(ref), detail: (enc?.detail ?? []).map(ref),
        tooltip: (enc?.tooltip ?? []).map(ref), path: enc?.path.map(ref),
        stack: layer?.stacked ?? false, fields: fields)
    return RenderInput(layout: layout, rows: renderRows(grid.marks), encoding: encoding)
}
