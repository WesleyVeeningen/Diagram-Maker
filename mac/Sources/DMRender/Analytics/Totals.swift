import DMCompiler
import DMSpec

// Grand totals and subtotals in the pane grid (port of src/render/analytics/totals.ts;
// filters-analytics.md §4.6).
//
// The compiler plans them as a `totals` post step (DMCompiler/Totals.swift): which total lines
// each shelf gets, and a query that re-aggregates the underlying rows per grouping set. This
// file puts the answer on screen: a "Grand Total" header line at the start or end of the shelf,
// a "Total" line closing each group of a subtotalled level, and one pane per new line × every
// line of the other shelf, holding the total rows as marks.
//
// "Total using Automatic" reads the query's rows. Sum, Average, Minimum and Maximum are
// two-pass totals: they aggregate the marks on screen instead, here.

public struct TotalsInput: Sendable {
    public var input: RenderInput
    public var compiled: CompiledView
    /// The page on screen and every page's header values (`PaneGrid.pages`, `.page`)
    public var pages: [[Scalar]]
    public var page: Int
    public var totals: Totals
    /// The rows of the totals query, or `nil` when it had nothing to ask
    public var totalRows: [Row]?

    public init(
        input: RenderInput, compiled: CompiledView, pages: [[Scalar]], page: Int, totals: Totals,
        totalRows: [Row]?
    ) {
        self.input = input
        self.compiled = compiled
        self.pages = pages
        self.page = page
        self.totals = totals
        self.totalRows = totalRows
    }
}

extension Row {
    /// A total row, not a mark
    public var isTotal: Bool { self[totalColumn] == .bool(true) }

    /// A missing column reads as null, like `row[column] ?? null`
    func value(_ column: String) -> Scalar { self[column] ?? .null }
}

/// One line of panes along a shelf, before slots: a header leaf, a subtotal or the grand total
private struct Line {
    /// Header levels this line keeps: the shelf's depth for a plain leaf
    var level: Int
    /// Values of the kept header levels
    var prefix: [Scalar]
    /// Index of the original leaf, for plain lines
    var old: Int?
}

private enum GrandSide { case start, end }

private func extendShelf(
    _ roots: [HeaderNode], columns: [String], levels: [Int], span: Int, grandAt: GrandSide
) -> (roots: [HeaderNode], lines: [Line]) {
    let depth = columns.count
    if depth == 0 { return (roots, [Line(level: 0, prefix: [], old: 0)]) }
    var lines: [Line] = []
    var leaf = 0
    func total(_ level: Int, _ label: String) -> HeaderNode {
        HeaderNode(
            field: columns[level], value: .null, label: label, span: span != 1 ? span : nil)
    }

    func walk(_ node: HeaderNode, _ level: Int, _ prefix: [Scalar]) -> HeaderNode {
        let values = prefix + [node.value]
        if node.children.isEmpty {
            lines.append(Line(level: depth, prefix: values, old: leaf))
            leaf += 1
            return node
        }
        var children = node.children.map { walk($0, level + 1, values) }
        if levels.contains(level + 1) && level + 1 < depth {
            children.append(total(level + 1, subtotalLabel))
            lines.append(Line(level: level + 1, prefix: values))
        }
        var copy = node
        copy.children = children
        return copy
    }

    let grand = levels.contains(0)
    let grandLine = Line(level: 0, prefix: [])
    if grand && grandAt == .start { lines.append(grandLine) }
    let walked = roots.map { walk($0, 0, []) }
    if grand && grandAt == .end { lines.append(grandLine) }
    let grandNode = total(0, grandTotalLabel)
    let extended =
        !grand ? walked : grandAt == .start ? [grandNode] + walked : walked + [grandNode]
    return (extended, lines)
}

private func unpivot(_ rows: [Row], _ members: [MeasureValuesMember]) -> [Row] {
    rows.flatMap { row in
        members.map { member in
            var copy = row
            copy[measureNamesColumn] = .string(member.pill)
            copy[measureValuesColumn] = row.value(member.column)
            return copy
        }
    }
}

/// Total using Sum / Average / Minimum / Maximum: aggregate the marks of each group
private func aggregateMarks(
    _ marks: [Row], dims: [String], keep: [String], using: TotalsUsing
) -> [Row] {
    let groupBy =
        marks.contains { $0[measureNamesColumn] != nil } ? keep + [measureNamesColumn] : keep
    let skip = Set(dims + [measureNamesColumn, totalColumn])
    var order: [[Scalar]] = []
    var groups: [[Scalar]: [Row]] = [:]
    for mark in marks {
        let key = groupBy.map { mark.value($0) }
        if groups[key] == nil { order.append(key) }
        groups[key, default: []].append(mark)
    }
    func aggregate(_ values: [Double]) -> Double {
        switch using {
        case .sum: Stats.sum(values)
        case .avg: Stats.mean(values)
        case .min: Stats.min(values)
        case .max: Stats.max(values)
        case .automatic: Stats.sum(values)
        }
    }
    return order.map { key in
        let group = groups[key]!
        var row: Row = [:]
        for column in groupBy { row[column] = group[0].value(column) }
        for column in group[0].keys where !skip.contains(column) {
            let values = group.compactMap { mark -> Double? in
                if case .number(let value)? = mark[column] { return value }
                return nil
            }
            row[column] =
                values.count == group.count && !values.isEmpty ? .number(aggregate(values)) : .null
        }
        row[groupingColumn] = .number(Double(groupingMask(dims, keep: keep)))
        return row
    }
}

/// The grouping set of a totals row (`Number(row.$grouping ?? 0)`); -1 matches no set
func groupingOf(_ row: Row) -> Int {
    switch row[groupingColumn] {
    case .number(let value)? where value.isFinite: Int(value)
    case .null?, nil: 0
    default: -1
    }
}

/// The renderer input with the totals in it: new header lines, new panes holding the total rows
/// (each flagged with `totalColumn`), and axes grown to fit them. Unchanged when the view asked
/// for no total lines.
public func withTotals(_ options: TotalsInput) -> RenderInput {
    let input = options.input
    let layout = input.layout
    guard let step = options.compiled.plan.totals, !layout.panes.isEmpty else { return input }
    if step.rowLevels.isEmpty && step.colLevels.isEmpty { return input }

    let shelves = options.compiled.paneLayout
    let rowColumns = shelves.rows.headers.map(\.column)
    let colColumns = shelves.columns.headers.map(\.column)
    let rowSpan = max(1, shelves.rows.axes.count)
    let colSpan = max(1, shelves.columns.axes.count)
    let dims = step.dims
    let pageColumns = shelves.pages.map(\.column)
    let page = options.page < options.pages.count ? options.pages[options.page] : []

    // What a (row level, column level) total keeps of the view's dimensions
    func keepFor(_ rowLevel: Int, _ colLevel: Int) -> [String] {
        let dropped = rowColumns.dropFirst(rowLevel) + colColumns.dropFirst(colLevel)
        return dims.filter { !dropped.contains($0) }
    }

    // The total rows of this page, from the query or from the marks
    var source: [Row]
    if options.totals.using == .automatic {
        guard let totalRows = options.totalRows else { return input }
        source = totalRows.filter { row in
            pageColumns.enumerated().allSatisfy { index, column in
                row.value(column) == (index < page.count ? page[index] : .null)
            }
        }
        for case .unpivotMeasureValues(let measures) in options.compiled.plan.post {
            source = unpivot(source, measures)
            break
        }
    } else {
        let marks = input.rows.filter { !$0.isTotal }
        var sets: [[String]] = []
        for r in step.rowLevels + [rowColumns.count] {
            for c in step.colLevels + [colColumns.count] {
                if r == rowColumns.count && c == colColumns.count { continue }
                let keep = keepFor(r, c)
                if !sets.contains(keep) { sets.append(keep) }
            }
        }
        source = sets.flatMap {
            aggregateMarks(marks, dims: dims, keep: $0, using: options.totals.using)
        }
    }

    let rowsShelf = extendShelf(
        layout.rowHeaders, columns: rowColumns, levels: step.rowLevels, span: rowSpan,
        grandAt: options.totals.columnGrandTotalsAt == .top ? .start : .end)
    let colsShelf = extendShelf(
        layout.colHeaders, columns: colColumns, levels: step.colLevels, span: colSpan,
        grandAt: options.totals.rowGrandTotalsAt == .left ? .start : .end)

    // Total rows by grouping set and the header values they keep
    struct Key: Hashable {
        var mask: Int
        var rows: [Scalar]
        var cols: [Scalar]
    }
    var index: [Key: [Row]] = [:]
    var levelPairs: [(r: Int, c: Int, mask: Int)] = []
    for r in 0...rowColumns.count {
        for c in 0...colColumns.count {
            levelPairs.append((r, c, groupingMask(dims, keep: keepFor(r, c))))
        }
    }
    for row in source {
        let mask = groupingOf(row)
        // Every (row level, col level) this mask can stand for
        for pair in levelPairs where pair.mask == mask {
            let key = Key(
                mask: mask, rows: rowColumns.prefix(pair.r).map { row.value($0) },
                cols: colColumns.prefix(pair.c).map { row.value($0) })
            index[key, default: []].append(row)
        }
    }

    var oldPanes: [[Int]: Pane] = [:]
    for pane in layout.panes { oldPanes[[pane.row, pane.col]] = pane }
    var rows = input.rows
    var panes: [Pane] = []
    var added: [(pane: Pane, marks: [Int])] = []

    for (i, rowLine) in rowsShelf.lines.enumerated() {
        for rs in 0..<rowSpan {
            for (j, colLine) in colsShelf.lines.enumerated() {
                for cs in 0..<colSpan {
                    let row = i * rowSpan + rs
                    let col = j * colSpan + cs
                    if let oldRow = rowLine.old, let oldCol = colLine.old {
                        if var pane = oldPanes[[oldRow * rowSpan + rs, oldCol * colSpan + cs]] {
                            pane.row = row
                            pane.col = col
                            panes.append(pane)
                        }
                        continue
                    }
                    let yFrom = oldPanes[[(rowLine.old ?? 0) * rowSpan + rs, 0]]
                    let xFrom = oldPanes[[0, (colLine.old ?? 0) * colSpan + cs]]
                    let mask = groupingMask(dims, keep: keepFor(rowLine.level, colLine.level))
                    let found =
                        index[Key(mask: mask, rows: rowLine.prefix, cols: colLine.prefix)] ?? []
                    var marks: [Int] = []
                    for total in found {
                        marks.append(rows.count)
                        var flagged = total
                        flagged[totalColumn] = .bool(true)
                        rows.append(flagged)
                    }
                    let pane = Pane(
                        row: row, col: col, marks: marks.map { UInt32($0) }, xAxis: xFrom?.xAxis,
                        yAxis: yFrom?.yAxis, layer: 0)
                    panes.append(pane)
                    added.append((pane, marks))
                }
            }
        }
    }

    var output = input
    output.rows = rows
    output.layout = PaneLayout(
        rowHeaders: rowsShelf.roots, colHeaders: colsShelf.roots, panes: panes,
        axes: widenAxes(layout.axes, added: added, rows: rows, encoding: input.encoding))
    return output
}

/// A total is usually far bigger than one mark: grow each axis to fit the new marks, stacked
/// when bars or areas stack
private func widenAxes(
    _ axes: [Axis], added: [(pane: Pane, marks: [Int])], rows: [Row], encoding: RenderEncoding
) -> [Axis] {
    let stacked =
        (encoding.stack ?? true) && (encoding.markType == .bar || encoding.markType == .area)
    return axes.map { axis in
        guard case .numbers(var low, var high) = axis.domain else { return axis }
        for (pane, marks) in added {
            let onAxis = axis.orientation == .x ? pane.xAxis : pane.yAxis
            if onAxis != axis.id { continue }
            let crossId = axis.orientation == .x ? pane.yAxis : pane.xAxis
            let cross = axes.first { $0.id == crossId }?.field
            var order: [Scalar] = []
            var sums: [Scalar: (positive: Double, negative: Double)] = [:]
            for index in marks {
                guard case .number(let value)? = rows[index][axis.field] else { continue }
                if !stacked {
                    low = min(low, value)
                    high = max(high, value)
                    continue
                }
                let key = cross.map { rows[index].value($0) } ?? .null
                if sums[key] == nil {
                    order.append(key)
                    sums[key] = (0, 0)
                }
                if value < 0 { sums[key]!.negative += value } else { sums[key]!.positive += value }
            }
            for key in order {
                let pair = sums[key]!
                low = min(low, pair.negative)
                high = max(high, pair.positive)
            }
        }
        var copy = axis
        copy.domain = .numbers(low, high)
        return copy
    }
}
