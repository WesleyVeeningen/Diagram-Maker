import DMCore
import DMSpec

// Drop rules: what can be dragged, where it can go, and which spec helper a drop runs (port of
// src/ui/dnd/rules.ts). Pure functions with no views, so the pill gesture, the keyboard and the
// tests all ask the same questions. DropRulesTests runs `canDrop` over the web's golden verdicts.

/// What is being dragged
public enum DragItem: Hashable, Sendable {
    /// A field from the data pane
    case field(Id)
    /// A pill already on the sheet
    case pill(Id)
    /// A filter card
    case filter(Id)
}

/// The shelves a pill can be dropped on by name. Measure Values has its own card.
public enum Shelf: String, CaseIterable, Sendable {
    case columns, rows, pages

    public var name: ShelfName {
        switch self {
        case .columns: .columns
        case .rows: .rows
        case .pages: .pages
        }
    }

    public var label: String {
        switch self {
        case .columns: "Columns"
        case .rows: "Rows"
        case .pages: "Pages"
        }
    }
}

public enum DropTarget: Hashable, Sendable {
    case shelf(Shelf)
    case filters
    /// Without a layer it is the first Marks card
    case encoding(EncodingName, layerId: Id? = nil)
    /// Dragging a pill back to the data pane takes it out of the view
    case remove

    public var label: String {
        switch self {
        case .shelf(let shelf): shelf.label
        case .filters: "Filters"
        case .encoding(let encoding, _): encoding.label
        case .remove: "the data pane"
        }
    }

    /// The same target on one Marks card. Other targets don't belong to a card.
    public func onLayer(_ layerId: Id) -> DropTarget {
        if case .encoding(let encoding, _) = self { return .encoding(encoding, layerId: layerId) }
        return self
    }
}

/// yes: the drop adds or moves; replace: it swaps out the pill already there; no: refused
public enum Verdict: String, Sendable {
    case yes, no, replace
}

extension EncodingName {
    /// Every encoding, in the order the Marks card shows them
    public static let all: [EncodingName] = [
        .single(.color), .single(.size), .single(.shape), .single(.path), .single(.angle),
        .list(.label), .list(.detail), .list(.tooltip),
    ]

    public var label: String {
        switch self {
        case .single(.color): "Color"
        case .single(.size): "Size"
        case .single(.shape): "Shape"
        case .single(.path): "Path"
        case .single(.angle): "Angle"
        case .list(.label): "Label"
        case .list(.detail): "Detail"
        case .list(.tooltip): "Tooltip"
        }
    }
}

/// Which encodings the Marks card offers for a mark type
public func encodings(for markType: MarkType) -> [EncodingName] {
    var list: [EncodingName] = [
        .single(.color), .single(.size), .list(.label), .list(.detail), .list(.tooltip),
    ]
    if markType == .shape { list.insert(.single(.shape), at: 2) }
    if markType == .line || markType == .polygon { list.append(.single(.path)) }
    if markType == .pie { list.insert(.single(.angle), at: 2) }
    return list
}

/// Where a dragged pill sits now, as a target and slot. A keyboard move starts here, so the
/// arrow keys step away from the pill's own place. Fields and filters have no home.
public func homeOf(_ item: DragItem, _ sheet: Sheet) -> (target: DropTarget, slot: Int?)? {
    guard case .pill(let pillId) = item, let location = findPill(sheet, pillId)?.location else {
        return nil
    }
    switch location {
    case .shelf(let name, let index):
        guard let shelf = Shelf(rawValue: name.rawValue) else { return nil }
        return (.shelf(shelf), index)
    case .marks(let layerId, let encoding, _):
        return (.encoding(encoding, layerId: layerId), nil)
    }
}

/// The sheet's data source. A sheet always points at one (validate() checks it).
func sheetSource(_ workbook: Workbook, _ sheet: Sheet) -> DataSource? {
    findDataSource(workbook, sheet.dataSourceId)
}

/// The pill as it would land: the pill itself, or the pill a field becomes on drop
private func draggedPill(_ item: DragItem, _ sheet: Sheet, _ dataSource: DataSource) -> Pill? {
    switch item {
    case .pill(let pillId): findPill(sheet, pillId)?.pill
    case .field(let fieldId): findField(dataSource, fieldId).map(previewPill)
    case .filter: nil
    }
}

/// Can this item be dropped on this target of the sheet?
public func canDrop(_ item: DragItem, _ target: DropTarget, _ sheet: Sheet, _ workbook: Workbook)
    -> Verdict
{
    if target == .remove {
        if case .field = item { return .no }
        return .yes
    }
    // Filter cards can only be taken off
    if case .filter = item { return .no }

    guard let dataSource = sheetSource(workbook, sheet),
        let pill = draggedPill(item, sheet, dataSource),
        let resolved = resolvePill(pill, dataSource)
    else { return .no }

    switch target {
    case .shelf(let shelf):
        // Pages steps through members, so it needs something discrete
        if shelf == .pages && resolved.kind == .continuous { return .no }
        return .yes
    case .filters:
        return resolved.field == nil ? .no : .yes
    case .remove:
        return .yes
    case .encoding(let encoding, let layerId):
        let layer = sheet.layers.first { $0.id == layerId } ?? sheet.layers[0]
        // Automatic shows the encodings of the mark it resolves to (Path for a line, say)
        let markType =
            layer.markType == .auto
            ? autoMarkType(sheet, dataSource, layerId: layer.id) : layer.markType
        if !encodings(for: markType).contains(encoding) { return .no }
        if encoding == .single(.shape) && resolved.kind == .continuous { return .no }
        guard case .single(let single) = encoding else { return .yes }
        let current = layer.encodings[single: single]
        if let current, current.id != pill.id { return .replace }
        return .yes
    }
}

// MARK: The drop itself

/// What a drop leaves behind, so the gesture can settle the ghost onto it
public enum Settle: Hashable, Sendable {
    case pill(Id)
    case filter(Id)
}

/// The command a drop runs: an undo label and a pure workbook edit
public struct Drop {
    public var label: String
    /// The pill or filter the drop creates or moves
    public var settle: Settle?
    public var apply: (Workbook) throws -> Workbook
}

/// The command a drop runs, or nil when it is refused. `slot` is the insertion point counted
/// over the shelf as it looks while dragging, with the dragged pill still in it (slot 2 = between
/// the 2nd and 3rd pill). `nil` = at the end.
public func dropCommand(
    _ item: DragItem, _ target: DropTarget, slot: Int?, _ sheet: Sheet, _ workbook: Workbook
) -> Drop? {
    guard canDrop(item, target, sheet, workbook) != .no,
        let dataSource = sheetSource(workbook, sheet)
    else { return nil }
    let sheetId = sheet.id
    let place = target.label

    if case .filter(let filterId) = item {
        let filter = sheet.filters.first { $0.id == filterId }
        let name =
            filter.flatMap { findField(dataSource, $0.field)?.name.string } ?? filterId.string
        return Drop(label: "Remove filter on \(name)") { workbook in
            try editSheet(workbook, sheetId) { $0.filters.removeAll { $0.id == filterId } }
        }
    }

    guard let pill = draggedPill(item, sheet, dataSource),
        let resolved = resolvePill(pill, dataSource)
    else { return nil }
    let title = pillTitle(pillText(pill, dataSource))

    if case .field(let fieldId) = item {
        if target == .filters { return filterDrop(title, pill, resolved, sheet) }
        let id = nextId("p", taken: sheetIds(sheet))
        guard let shelfTarget = shelfTarget(target, slot) else { return nil }
        return Drop(label: "Add \(title) to \(place)", settle: .pill(id)) { workbook in
            try addFieldToShelf(workbook, sheetId, fieldId, shelfTarget, NewPill(id: id))
        }
    }

    // Moving a pill that is already on the sheet
    guard case .pill(let pillId) = item, let location = findPill(sheet, pillId)?.location else {
        return nil
    }
    if target == .remove {
        return Drop(label: "Remove \(title)") { workbook in
            try removeField(workbook, sheetId, pillId)
        }
    }
    // Like the original: the pill stays where it is and a filter on its field is added
    if target == .filters { return filterDrop(title, pill, resolved, sheet) }

    if case .encoding(let encoding, let layerId) = target,
        case .marks(let pillLayer, let pillEncoding, _) = location,
        pillEncoding == encoding, pillLayer == (layerId ?? sheet.layers[0].id)
    {
        // Dropped back on its own encoding: nothing changes, so no undo step
        return Drop(label: "Move", settle: .pill(pillId)) { $0 }
    }
    // moveField counts the index after the pill was taken out of its list
    var index = slot
    if let slotIndex = slot, case .shelf(let shelf) = target,
        case .shelf(let from, let fromIndex) = location, from == shelf.name, slotIndex > fromIndex
    {
        index = slotIndex - 1
    }
    guard let shelfTarget = shelfTarget(target, index) else { return nil }
    return Drop(label: "Move \(title) to \(place)", settle: .pill(pillId)) { workbook in
        try moveField(workbook, sheetId, pillId, shelfTarget)
    }
}

private func shelfTarget(_ target: DropTarget, _ index: Int?) -> ShelfTarget? {
    switch target {
    case .shelf(let shelf): .shelf(shelf.name, index: index)
    case .encoding(let encoding, let layerId): .marks(encoding: encoding, layerId: layerId)
    case .filters, .remove: nil
    }
}

/// A filter that keeps everything, like a fresh drop on Filters before its dialog is used
private func keepAllFilter(_ id: Id, _ pill: Pill, _ resolved: ResolvedPill) -> Filter {
    if resolved.role == .measure {
        return Filter(
            id: id, field: pill.field, stage: .measure, aggregation: resolved.aggregation,
            condition: .range(RangeCondition(includeNull: true)))
    }
    return Filter(
        id: id, field: pill.field, date: pill.date, stage: .dimension,
        condition: .list(ListCondition(values: [], exclude: true)))
}

private func filterDrop(_ title: String, _ pill: Pill, _ resolved: ResolvedPill, _ sheet: Sheet)
    -> Drop
{
    let id = nextId("f", taken: sheetIds(sheet))
    let filter = keepAllFilter(id, pill, resolved)
    let sheetId = sheet.id
    return Drop(label: "Filter on \(title)", settle: .filter(id)) { workbook in
        try editSheet(workbook, sheetId) { $0.filters.append(filter) }
    }
}

/// DMSpec has no public `addFilter` / `removeFilter` yet (they come with the filters port), so
/// the two filter drops edit the sheet's filter list here, the way those helpers do.
private func editSheet(_ workbook: Workbook, _ sheetId: Id, _ edit: (inout Sheet) -> Void) throws
    -> Workbook
{
    guard let index = workbook.sheets.firstIndex(where: { $0.id == sheetId }) else {
        throw SpecError("Unknown sheet \"\(sheetId)\"")
    }
    var copy = workbook
    edit(&copy.sheets[index])
    return copy
}

// MARK: Automatic mark type

/// The mark an Automatic card resolves to (port of src/showme/autoMark.ts). It lives here until
/// DMShowMe is ported; `canDrop` only needs it to know which encodings the card offers.
/// First match wins; x and y are the innermost pills of Columns and Rows:
/// 1. longitude × latitude -> map (a place with polygons on the card) or circle
/// 2. date dimension × continuous measure -> line
/// 3. continuous × continuous -> circle
/// 4. continuous on one axis -> bar
/// 5. no axis, a continuous measure on Color -> square
/// 6. anything else -> text
func autoMarkType(_ sheet: Sheet, _ dataSource: DataSource, layerId: Id?) -> MarkType {
    let layer = sheet.layers.first { $0.id == layerId } ?? sheet.layers[0]
    let resolve = { (pill: Pill?) in pill.flatMap { resolvePill($0, dataSource) } }

    // A per-measure card is drawn against its own measure, not the last pill on the shelf
    var x = sheet.columns.last
    var y = sheet.rows.last
    if let own = layer.pillId {
        x = sheet.columns.first { $0.id == own } ?? x
        y = sheet.rows.first { $0.id == own } ?? y
    }
    let innerX = resolve(x)
    let innerY = resolve(y)

    func isLatLong(_ longitude: ResolvedPill?, _ latitude: ResolvedPill?) -> Bool {
        longitude?.field?.base.geoRole == .longitude && latitude?.field?.base.geoRole == .latitude
    }
    func isDate(_ pill: ResolvedPill?) -> Bool {
        guard let pill else { return false }
        return pill.role == .dimension && isDateType(pill.dataType)
    }
    func isAxis(_ pill: ResolvedPill?) -> Bool { pill?.kind == .continuous }
    func isMeasureAxis(_ pill: ResolvedPill?) -> Bool { isAxis(pill) && !isDate(pill) }

    if isLatLong(innerX, innerY) || isLatLong(innerY, innerX) {
        let polygonRoles: Set<GeoRole> = [.country, .state, .county, .postcode]
        let onCard = sheetPills(sheet).filter {
            if case .marks(let id, _, _) = $0.location { return id == layer.id }
            return false
        }
        let hasPolygon = onCard.contains { located in
            guard let role = findField(dataSource, located.pill.field)?.base.geoRole else {
                return false
            }
            return polygonRoles.contains(role)
        }
        return hasPolygon ? .map : .circle
    }
    if (isDate(innerX) && isMeasureAxis(innerY)) || (isDate(innerY) && isMeasureAxis(innerX)) {
        return .line
    }
    if isAxis(innerX) && isAxis(innerY) { return .circle }
    if isAxis(innerX) || isAxis(innerY) { return .bar }
    let color = resolve(layer.encodings.color)
    if color?.role == .measure && color?.kind == .continuous { return .square }
    return .text
}
