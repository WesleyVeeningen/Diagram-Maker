import DMCore
import DMSpec

// assemble(): the rows the marks query returned, laid out as a pane grid (vizql.md §4, "From
// expression to pane grid"; port of src/compiler/assemble.ts). Pure, like `compile`.
//
// 1. Run the post steps: the Measure Values unpivot and the table calc filters that hide marks.
//    (Table calcs join them in #106; totals are placed by DMRender/Analytics.)
// 2. Split the marks by page and keep the page being shown.
// 3. Evaluate the Rows and Columns headers: distinct tuples (nest) or every combination (cross,
//    Show Empty), sorted per level.
// 4. One row of panes per row tuple and axis slot, same for columns. Each mark lands in the pane
//    of its tuples.
// 5. One axis per continuous pill, with a range shared by the whole view.

// MARK: - The grid

/// A header cell. `start` and `span` count pane lines (rows or columns of panes).
public struct HeaderNode: Hashable, Sendable {
    public var value: Scalar
    public var level: Int
    public var start: Int
    public var span: Int
    public var children: [HeaderNode]
}

/// One row (or column) of panes: a header tuple, plus the axis slot it shows
public struct PaneLine: Hashable, Sendable {
    public var tuple: [Scalar]
    /// Index into `ShelfLayout.axes`. `nil` when the shelf has no axis.
    public var slot: Int?
}

public enum AxisOrientation: String, Hashable, Sendable {
    case x, y
}

public enum AxisSide: String, Hashable, Sendable {
    case primary, secondary
}

public enum AxisDomain: Hashable, Sendable {
    case numeric(Double, Double)
    case text(JSString, JSString)
}

public struct Axis: Hashable, Sendable {
    /// "x:p3" or "y:p2"
    public var id: String
    public var orientation: AxisOrientation
    public var pill: Id
    public var column: String
    public var caption: String
    /// Dual axis: the second pill's axis is drawn on the other side
    public var side: AxisSide
    /// Uniform across every pane of the view (and every page), so pages don't jump
    public var domain: AxisDomain?
}

public struct Pane: Hashable, Sendable {
    public var row: Int
    public var col: Int
    /// Indexes into `PaneGrid.marks`
    public var marks: [Int]
    public var xAxes: [String]
    public var yAxes: [String]
}

public struct PaneGrid: Sendable {
    /// Members of the page levels, in order. One empty tuple when there are no Pages.
    public var pages: [[Scalar]]
    public var page: Int
    /// The marks of this page, after the Measure Values unpivot
    public var marks: MarkTable
    public var rowHeaders: [HeaderNode]
    public var colHeaders: [HeaderNode]
    public var rows: [PaneLine]
    public var cols: [PaneLine]
    public var panes: [Pane]
    public var axes: [Axis]
    public var warnings: [Diagnostic]
}

public struct AssembleOptions: Sendable {
    /// Which page to lay out, as an index into `PaneGrid.pages`
    public var page: Int
    /// Guard rail: above this many panes, no panes are laid out (architecture.md §8)
    public var maxPanes: Int
    /// Guard rail: above this many marks, nothing is laid out and the grid carries a warning.
    /// `nil` is "show anyway".
    public var maxMarks: Int?

    public static let defaultMaxPanes = 2500
    public static let defaultMaxMarks = 100_000

    public init(
        page: Int = 0, maxPanes: Int = defaultMaxPanes, maxMarks: Int? = defaultMaxMarks
    ) {
        self.page = page
        self.maxPanes = maxPanes
        self.maxMarks = maxMarks
    }
}

public func assemble(
    _ compiled: CompiledView, _ rows: MarkTable, options: AssembleOptions = .init()
)
    -> PaneGrid
{
    let layout = compiled.paneLayout
    var warnings: [Diagnostic] = []

    // The unpivot multiplies the marks, so the mark cap looks at the count it would produce
    var multiplier = 1
    for case .unpivotMeasureValues(let measures) in compiled.plan.post {
        multiplier *= measures.count
    }
    if let maxMarks = options.maxMarks, rows.rowCount * multiplier > maxMarks {
        warnings.append(
            Diagnostic(
                severity: .warning,
                message: "The view has \(rows.rowCount * multiplier) marks, more than \(maxMarks)"))
        return PaneGrid(
            pages: [[]], page: 0, marks: rows, rowHeaders: [], colHeaders: [], rows: [], cols: [],
            panes: [], axes: [], warnings: warnings)
    }

    // Steps 8 and 9 work on marks, so they run before the layout
    let allMarks = runPostSteps(compiled.plan.post, rows)

    // Pages: keep the marks of one page
    let pages = headerTuples(layout.pages, allMarks)
    let page = min(max(options.page, 0), max(pages.count - 1, 0))
    let marks: MarkTable
    if layout.pages.isEmpty {
        marks = allMarks
    } else {
        let pageTuple = pages.isEmpty ? nil : pages[page]
        let tuples = markTuples(allMarks, layout.pages)
        let kept = tuples.indices.filter { tuples[$0] == pageTuple }
        marks = allMarks.selecting(rows: kept)
    }

    // Header tuples and the lines of panes they make
    let rowTuples = headerTuples(layout.rows.headers, marks)
    let colTuples = headerTuples(layout.columns.headers, marks)
    let rowLines = paneLines(rowTuples, layout.rows)
    let colLines = paneLines(colTuples, layout.columns)
    let rowSpan = max(layout.rows.axes.count, 1)
    let colSpan = max(layout.columns.axes.count, 1)

    // Put each mark in the bucket of its row and column tuple
    let rowIndex = indexTuples(rowTuples)
    let colIndex = indexTuples(colTuples)
    let markRows = markTuples(marks, layout.rows.headers)
    let markCols = markTuples(marks, layout.columns.headers)
    var buckets: [Bucket: [Int]] = [:]
    for index in 0..<marks.rowCount {
        guard let row = rowIndex[markRows[index]], let col = colIndex[markCols[index]] else {
            continue
        }
        buckets[Bucket(row: row, col: col), default: []].append(index)
    }

    var panes: [Pane] = []
    let paneCount = rowLines.count * colLines.count
    if paneCount > options.maxPanes {
        warnings.append(
            Diagnostic(
                severity: .warning,
                message: "The view has \(paneCount) panes, more than \(options.maxPanes)"))
    } else {
        panes.reserveCapacity(paneCount)
        for (row, rowLine) in rowLines.enumerated() {
            for (col, colLine) in colLines.enumerated() {
                let key = Bucket(row: row / rowSpan, col: col / colSpan)
                panes.append(
                    Pane(
                        row: row, col: col, marks: buckets[key] ?? [],
                        xAxes: axisIds(.x, layout.columns, colLine),
                        yAxes: axisIds(.y, layout.rows, rowLine)))
            }
        }
    }

    return PaneGrid(
        pages: pages, page: page, marks: marks,
        rowHeaders: headerTree(rowTuples, depth: layout.rows.headers.count, linesPerTuple: rowSpan),
        colHeaders: headerTree(
            colTuples, depth: layout.columns.headers.count, linesPerTuple: colSpan),
        rows: rowLines, cols: colLines, panes: panes, axes: buildAxes(layout, allMarks),
        warnings: warnings)
}

private struct Bucket: Hashable {
    var row: Int
    var col: Int
}

// MARK: - Post steps

public func runPostSteps(_ post: [PostStep], _ rows: MarkTable) -> MarkTable {
    var marks = rows
    for step in post {
        switch step {
        case .unpivotMeasureValues(let measures):
            marks = marks.unpivoted(measures)
        // Step 9: hide marks. Whatever step 8 computed stays as it was.
        case .tableCalcFilter(_, let column, let keep):
            marks = marks.masked(column: column, test: keep)
        // Totals are rows of their own query: the renderer places them
        case .totals: break
        }
    }
    return marks
}

// MARK: - Sorting header values

/// Text compares by code point, so 東京 comes after Zürich (fixtures/README.md). Comparing
/// UTF-16 units would differ for characters outside the BMP. Negative, zero or positive.
func compareText(_ a: JSString, _ b: JSString) -> Int {
    var i = 0
    var j = 0
    let (unitsA, unitsB) = (a.units, b.units)
    while i < unitsA.count && j < unitsB.count {
        let (codeA, widthA) = codePoint(unitsA, i)
        let (codeB, widthB) = codePoint(unitsB, j)
        if codeA != codeB { return codeA < codeB ? -1 : 1 }
        i += widthA
        j += widthB
    }
    return (unitsA.count - i) - (unitsB.count - j)
}

/// `codePointAt`: a surrogate pair is one code point, a lone surrogate is itself
private func codePoint(_ units: [UInt16], _ index: Int) -> (UInt32, Int) {
    let unit = units[index]
    if UTF16.isLeadSurrogate(unit), index + 1 < units.count,
        UTF16.isTrailSurrogate(units[index + 1])
    {
        let high = UInt32(unit) - 0xD800
        let low = UInt32(units[index + 1]) - 0xDC00
        return (0x10000 + (high << 10) + low, 2)
    }
    return (UInt32(unit), 1)
}

private func typeOrder(_ value: Scalar) -> Int {
    switch value {
    case .bool: 0
    case .number: 1
    case .string: 2
    case .null: 3
    }
}

/// Ascending, nulls last
func compareValues(_ a: Scalar, _ b: Scalar) -> Int {
    if a == b { return 0 }
    switch (a, b) {
    case (.null, _): return 1
    case (_, .null): return -1
    case (.number(let x), .number(let y)):
        let difference = x - y
        return difference < 0 ? -1 : (difference > 0 ? 1 : 0)
    case (.string(let x), .string(let y)): return compareText(x, y)
    case (.bool(let x), .bool(let y)): return x == y ? 0 : (x ? 1 : -1)
    default: return typeOrder(a) - typeOrder(b)
    }
}

private typealias TupleComparator = ([Scalar], [Scalar]) -> Int

/// Value order for one level, nulls last when sorting descending too
private func directionComparator(_ direction: SortDirection) -> (Scalar, Scalar) -> Int {
    if direction == .asc { return compareValues }
    return { a, b in
        if a == .null || b == .null { return compareValues(a, b) }
        return compareValues(b, a)
    }
}

/// The order of header level `index`, comparing whole tuples so a nested sort can look at the
/// outer headers. `nested` is false where tuples aren't known yet (crossed domains).
private func levelComparator(
    _ levels: [HeaderLevel], _ index: Int, _ marks: MarkTable, nested: Bool
) -> TupleComparator {
    let level = levels[index]
    let byValue = directionComparator(level.direction)

    // Fixed members (Measure Names) or a manual sort: listed members by position. Anything not
    // listed goes after them, in value order.
    if let listed = level.members ?? level.order {
        func position(_ value: Scalar) -> Int { listed.firstIndex(of: value) ?? listed.count }
        return { a, b in
            let order = position(a[index]) - position(b[index])
            return order != 0 ? order : compareValues(a[index], b[index])
        }
    }

    // Sort by field: each member's value sits in the sort column of its marks
    if let sortColumn = level.sortColumn {
        let keyLevels = nested && level.sortNested == true ? Array(levels[...index]) : [level]
        func keyOf(_ tuple: [Scalar]) -> [Scalar] {
            nested && level.sortNested == true ? Array(tuple[...index]) : [tuple[index]]
        }
        var values: [[Scalar]: Scalar] = [:]
        let keys = markTuples(marks, keyLevels)
        for row in 0..<marks.rowCount { values[keys[row]] = marks.scalar(sortColumn, at: row) }
        return { a, b in
            let order = byValue(values[keyOf(a)] ?? .null, values[keyOf(b)] ?? .null)
            return order != 0 ? order : compareValues(a[index], b[index])
        }
    }
    return { a, b in byValue(a[index], b[index]) }
}

// MARK: - Header tuples, pane lines and header trees

/// The header values of every mark, one tuple per row
private func markTuples(_ marks: MarkTable, _ levels: [HeaderLevel]) -> [[Scalar]] {
    let columns = levels.map { marks.index(of: $0.column).map { marks.columns[$0] } }
    return (0..<marks.rowCount).map { row in
        columns.map { $0?.scalar(at: row) ?? .null }
    }
}

private func indexTuples(_ tuples: [[Scalar]]) -> [[Scalar]: Int] {
    var index: [[Scalar]: Int] = [:]
    for (position, tuple) in tuples.enumerated() { index[tuple] = position }
    return index
}

/// A stable sort, like `Array.prototype.sort`: equal elements keep their order
private func stableSorted<Element>(_ items: [Element], _ compare: (Element, Element) -> Int)
    -> [Element]
{
    items.enumerated().sorted { lhs, rhs in
        let order = compare(lhs.element, rhs.element)
        return order != 0 ? order < 0 : lhs.offset < rhs.offset
    }.map(\.element)
}

/// The header tuples of a shelf (or the pages), sorted. Nest keeps the combinations in the data,
/// cross pads every combination of each level's values. No levels gives one empty tuple: a single
/// row (or column) of panes.
func headerTuples(_ levels: [HeaderLevel], _ marks: MarkTable) -> [[Scalar]] {
    if levels.isEmpty { return [[]] }

    if levels.contains(where: { $0.join == .cross }) {
        let domains: [[Scalar]] = levels.enumerated().map { index, level in
            if let members = level.members { return members }
            // Each value at its own index, so the level's comparator can read it
            let compare = levelComparator(levels, index, marks, nested: false)
            let column = marks.index(of: level.column).map { marks.columns[$0] }
            var seen = Set<Scalar>()
            var values: [Scalar] = []
            for row in 0..<marks.rowCount {
                let value = column?.scalar(at: row) ?? .null
                if seen.insert(value).inserted { values.append(value) }
            }
            func at(_ value: Scalar) -> [Scalar] {
                var tuple = [Scalar](repeating: .null, count: index + 1)
                tuple[index] = value
                return tuple
            }
            return stableSorted(values) { compare(at($0), at($1)) }
        }
        return domains.reduce([[]] as [[Scalar]]) { tuples, domain in
            tuples.flatMap { tuple in domain.map { tuple + [$0] } }
        }
    }

    var seen = Set<[Scalar]>()
    var unique: [[Scalar]] = []
    for tuple in markTuples(marks, levels) where seen.insert(tuple).inserted {
        unique.append(tuple)
    }
    let comparators = levels.indices.map { levelComparator(levels, $0, marks, nested: true) }
    return stableSorted(unique) { a, b in
        for compare in comparators {
            let order = compare(a, b)
            if order != 0 { return order }
        }
        return 0
    }
}

/// Each tuple gets one line of panes per axis slot (concatenated measures), or one line when the
/// shelf has no axis
private func paneLines(_ tuples: [[Scalar]], _ shelf: ShelfLayout) -> [PaneLine] {
    if shelf.axes.isEmpty { return tuples.map { PaneLine(tuple: $0, slot: nil) } }
    return tuples.flatMap { tuple in shelf.axes.indices.map { PaneLine(tuple: tuple, slot: $0) } }
}

/// Nested header cells. The tuples are sorted, so equal values at a level sit together.
func headerTree(_ tuples: [[Scalar]], depth: Int, linesPerTuple: Int) -> [HeaderNode] {
    typealias Item = (tuple: [Scalar], index: Int)

    func build(_ level: Int, _ items: [Item]) -> [HeaderNode] {
        if level >= depth { return [] }
        var nodes: [HeaderNode] = []
        var group: [Item] = []

        func close() {
            guard let first = group.first else { return }
            nodes.append(
                HeaderNode(
                    value: first.tuple[level], level: level, start: first.index * linesPerTuple,
                    span: group.count * linesPerTuple, children: build(level + 1, group)))
        }
        for item in items {
            if let first = group.first, first.tuple[level] != item.tuple[level] {
                close()
                group = []
            }
            group.append(item)
        }
        close()
        return nodes
    }
    return build(0, tuples.enumerated().map { (tuple: $0.element, index: $0.offset) })
}

// MARK: - Axes

private func axisIds(_ orientation: AxisOrientation, _ shelf: ShelfLayout, _ line: PaneLine)
    -> [String]
{
    guard let slot = line.slot else { return [] }
    return shelf.axes[slot].pills.map { "\(orientation.rawValue):\($0.pill.string)" }
}

private func buildAxes(_ layout: PaneLayout, _ marks: MarkTable) -> [Axis] {
    var axes: [Axis] = []
    let shelves: [(orientation: AxisOrientation, shelf: ShelfLayout, other: ShelfLayout)] = [
        (.x, layout.columns, layout.rows), (.y, layout.rows, layout.columns),
    ]

    for (orientation, shelf, other) in shelves {
        for slot in shelf.axes {
            var slotAxes = slot.pills.enumerated().map { index, axisPill -> Axis in
                let layer = layout.layers.first { $0.id == axisPill.layer }
                // Stacked marks need the range of the stacks, not of single marks
                let stackBy = layer?.stacked == true ? stackKeyColumns(layout, other) : nil
                return Axis(
                    id: "\(orientation.rawValue):\(axisPill.pill.string)", orientation: orientation,
                    pill: axisPill.pill, column: axisPill.column, caption: axisPill.caption,
                    side: index == 0 ? .primary : .secondary,
                    domain: axisDomain(
                        marks, axisPill.column, includeZero: axisPill.includeZero, stackBy: stackBy)
                )
            }

            // Synchronized dual axes share one range
            if slot.synchronized && slotAxes.count == 2 {
                let shared = unionDomain(slotAxes[0].domain, slotAxes[1].domain)
                for index in slotAxes.indices { slotAxes[index].domain = shared }
            }
            axes.append(contentsOf: slotAxes)
        }
    }
    return axes
}

/// Marks stack when they share a pane and a position along the other axis
private func stackKeyColumns(_ layout: PaneLayout, _ other: ShelfLayout) -> [String] {
    let headers = layout.pages + layout.rows.headers + layout.columns.headers
    let otherAxes = other.axes.flatMap(\.pills)
    return headers.map(\.column) + otherAxes.map(\.column)
}

/// A JavaScript `String(value)` of a cell
private func jsText(_ value: Scalar) -> JSString {
    switch value {
    case .string(let text): text
    case .number(let number): JSString(jsString(number))
    case .bool(let flag): JSString(flag ? "true" : "false")
    case .null: JSString("null")
    }
}

private func axisDomain(
    _ marks: MarkTable, _ column: String, includeZero: Bool, stackBy: [String]?
) -> AxisDomain? {
    guard let position = marks.index(of: column) else { return includeZero ? .numeric(0, 0) : nil }
    let source = marks.columns[position]

    // Numbers, the common case, are read straight from their buffer
    var numbers: [Double] = []
    var texts: [Scalar] = []
    var anyText = false
    if stackBy == nil, case .number(let buffer) = source.data {
        numbers =
            source.valid.map { flags in buffer.indices.filter { flags[$0] }.map { buffer[$0] } }
            ?? buffer
    } else {
        for row in 0..<marks.rowCount {
            let value = source.scalar(at: row)
            if value == .null { continue }
            texts.append(value)
            if case .number(let number) = value { numbers.append(number) } else { anyText = true }
        }
    }
    let count = anyText || !texts.isEmpty ? texts.count : numbers.count
    if count == 0 { return includeZero ? .numeric(0, 0) : nil }

    // Dates and other text: the first and last value
    if anyText {
        let sorted = stableSorted(texts.map(jsText), compareText)
        return .text(sorted[0], sorted[sorted.count - 1])
    }

    if let stackBy {
        // Positive and negative marks stack away from zero separately
        var positive: [[Scalar]: Double] = [:]
        var negative: [[Scalar]: Double] = [:]
        let keys = stackBy.map { name in marks.index(of: name).map { marks.columns[$0] } }
        for row in 0..<marks.rowCount {
            guard case .number(let value) = source.scalar(at: row) else { continue }
            let key = keys.map { $0?.scalar(at: row) ?? .null }
            if value >= 0 {
                positive[key, default: 0] += value
            } else {
                negative[key, default: 0] += value
            }
        }
        numbers = Array(positive.values) + Array(negative.values) + [0]
    }

    var low = includeZero ? 0 : numbers[0]
    var high = low
    for value in numbers {
        if value < low { low = value }
        if value > high { high = value }
    }
    return .numeric(low, high)
}

private func unionDomain(_ a: AxisDomain?, _ b: AxisDomain?) -> AxisDomain? {
    guard let a else { return b }
    guard let b else { return a }
    if case .numeric(let aLow, let aHigh) = a, case .numeric(let bLow, let bHigh) = b {
        return .numeric(min(aLow, bLow), max(aHigh, bHigh))
    }
    return a
}
