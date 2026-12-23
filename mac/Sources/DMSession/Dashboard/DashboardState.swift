import DMCore
import DMDashboard
import DMSpec
import Foundation
import Observation

/// One dashboard's editor: everything on screen that is not spec (port of the state in
/// src/ui/dashboard/DashboardEditor.tsx, DashboardCanvas.tsx and dragState.ts).
///
/// - The layout is solved from the dashboard, or from a draft while a split or floating tile is
///   dragged. A draft is drawn frame by frame and committed as one undo step on release.
/// - A drag carries what is dragged and where the pointer is on the canvas; `plan` is the exact
///   rectangle the tile will take, and the drop makes the same plan, so they can't disagree.
/// - Every gesture ends in one call here (`drop`, `endSplit`, …), which is the call the headless
///   tests make instead of a mouse.
@Observable
public final class DashboardState {
    public let dashboardId: Id
    /// The space the canvas has: what an automatic or range dashboard fills
    public var viewport = Size(width: 0, height: 0)
    /// New tiles float (the pane's Tiled / Floating switch). Shift flips it for one drop.
    public var floatingByDefault = false
    public private(set) var draft: Dashboard?
    public private(set) var drag: DashboardDrag?
    /// The tiled drop shown while a floating tile is moved with Shift held
    public private(set) var movePlan: DropPlan?
    private var selectedRaw: Id?
    /// Each quick filter's members, under what they depend on (`memberKey`), so a tile drawn
    /// again shows them at once instead of fetching first
    public private(set) var members: [String: [Scalar]] = [:]

    @ObservationIgnored weak var session: WorkbookSession?
    /// The dashboard and layout a split or floating drag started from
    @ObservationIgnored private var editBase: (dashboard: Dashboard, layout: SolvedLayout)?
    @ObservationIgnored private var solved:
        (dashboard: Dashboard, viewport: Size, layout: SolvedLayout)?
    /// Previews are solved on a copy of the dashboard, so they are kept per dashboard value
    @ObservationIgnored private var previews: (dashboard: Dashboard, rects: [String: Rect?])?

    init(dashboardId: Id, session: WorkbookSession) {
        self.dashboardId = dashboardId
        self.session = session
    }

    public var workbook: Workbook { session?.workbook ?? createWorkbook() }

    /// The dashboard as saved, or nil once it was deleted
    public var dashboard: Dashboard? {
        session?.workbook.dashboards.first { $0.id == dashboardId }
    }

    /// The layout on screen, drafts included
    public var layout: SolvedLayout {
        guard let shown = draft ?? dashboard else {
            return SolvedLayout(canvas: viewport, zones: [], containers: [])
        }
        return solve(shown)
    }

    private func solve(_ dashboard: Dashboard) -> SolvedLayout {
        if let solved, solved.dashboard == dashboard, solved.viewport == viewport {
            return solved.layout
        }
        let layout = solveLayout(dashboard, viewport: viewport)
        solved = (dashboard, viewport, layout)
        return layout
    }

    /// The selected tile. A tile that was undone away is no selection.
    public var selectedId: Id? {
        get {
            guard let selectedRaw, layout.zones.contains(where: { $0.nodeId == selectedRaw })
            else { return nil }
            return selectedRaw
        }
        set { selectedRaw = newValue }
    }

    public var selectedZone: SolvedZone? {
        selectedId.flatMap { id in layout.zones.first { $0.nodeId == id } }
    }

    /// Nothing on the dashboard yet: the canvas says what to do
    public var isEmpty: Bool {
        guard let dashboard else { return true }
        if case .container(let root) = dashboard.root, root.children.isEmpty {
            return dashboard.floating.isEmpty
        }
        return false
    }

    // MARK: Committing

    /// One undoable edit of this dashboard. Returns false when it threw.
    @discardableResult
    public func commit(
        _ label: String, mergeKey: String? = nil,
        _ update: @escaping @Sendable (Dashboard) throws -> Dashboard
    ) -> Bool {
        guard let session else { return false }
        let id = dashboardId
        return session.dispatch(
            Command(
                label, mergeKey: mergeKey,
                apply: { workbook in
                    guard let dashboard = workbook.dashboards.first(where: { $0.id == id }) else {
                        throw SpecError("Unknown dashboard \"\(id.string)\"")
                    }
                    let next = try update(dashboard)
                    return try updateDashboardIn(workbook, id) { _ in next }
                },
                select: { _ in id })
        ).isDone
    }

    private func name(of id: Id) -> String {
        guard let dashboard, let located = locateNode(dashboard, id),
            case .item(let item) = located.node
        else { return "Tile" }
        return tileName(item.item, workbook)
    }

    // MARK: Dropping

    /// What a drop of `subject` at `point` (canvas pixels) would do, or nil where it can't land
    public func plan(for subject: DropSubject, at point: Point, shift: Bool) -> DropPlan? {
        guard let dashboard else { return nil }
        let layout = solve(dashboard)
        guard Rect(size: layout.canvas).contains(point) else { return nil }

        let moving: Id? = if case .move(let nodeId) = subject { nodeId } else { nil }
        let movingZone = moving.flatMap { id in layout.zones.first { $0.nodeId == id } }
        // New tiles follow the pane's switch, a moved tile keeps its kind; Shift flips both
        let floating = (movingZone?.floating ?? floatingByDefault) != shift

        if floating {
            let size: Size
            if let movingZone {
                size = Size(width: movingZone.rect.width, height: movingZone.rect.height)
            } else if case .new(let item) = subject {
                size = defaultFloatingSize(item)
            } else {
                size = defaultFloatingSize(.blank)
            }
            return .floating(rect: floatingRectAt(point, size: size, canvas: layout.canvas))
        }

        guard let target = tiledTargetAt(dashboard, layout, point, moving: moving),
            let rect = preview(dashboard, subject, target, layout.canvas)
        else { return nil }
        return .tiled(target, rect: rect)
    }

    private func preview(
        _ dashboard: Dashboard, _ subject: DropSubject, _ target: TiledDropTarget, _ canvas: Size
    ) -> Rect? {
        if previews?.dashboard != dashboard { previews = (dashboard, [:]) }
        let who: String
        switch subject {
        case .move(let nodeId): who = nodeId.string
        case .new(let item): who = "new:\(item)"
        }
        let key = "\(who):\(target.nodeId.string):\(target.edge):\(canvas.width)x\(canvas.height)"
        if let cached = previews?.rects[key] { return cached }
        let rect = previewTiledDrop(dashboard, subject, target, canvas: canvas)
        previews?.rects[key] = rect
        return rect
    }

    /// The drop: the same plan the indicator showed. Returns the tile it made or moved, now
    /// selected, or nil when nothing could land there.
    @discardableResult
    public func drop(_ subject: DropSubject, label: String, at point: Point, shift: Bool) -> Id? {
        guard let planned = plan(for: subject, at: point, shift: shift), let dashboard else {
            return nil
        }
        let id: Id
        let done: Bool
        switch (subject, planned) {
        case (.new(let item), .tiled(let target, _)):
            id = newNodeId(dashboard)
            done = commit("Add \(label)") { try addTiled($0, item, target) }
        case (.new(let item), .floating(let rect)):
            id = newNodeId(dashboard)
            done = commit("Add \(label)") { addFloating($0, item, rect) }
        case (.move(let nodeId), .tiled(let target, _)):
            id = nodeId
            done = commit("Move \(label)") { try moveToTiled($0, nodeId, target) }
        case (.move(let nodeId), .floating(let rect)):
            id = nodeId
            done = commit("Float \(label)") { moveToFloating($0, nodeId, rect) }
        }
        guard done else { return nil }
        selectedId = id
        return id
    }

    /// A press on a pane entry or a tile's grip turned into a drag
    public func beginDrag(_ subject: DropSubject, label: String) {
        drag = DashboardDrag(subject: subject, label: label, point: nil, shift: false)
    }

    /// The pointer moved, or Shift went down or up. `point` is nil off the canvas.
    public func moveDrag(to point: Point?, shift: Bool) {
        guard drag != nil else { return }
        drag?.point = point
        drag?.shift = shift
    }

    /// Released: drops where the plan said, or nowhere when off the canvas
    @discardableResult
    public func endDrag() -> Id? {
        guard let ended = drag else { return nil }
        drag = nil
        guard let point = ended.point else { return nil }
        return drop(ended.subject, label: ended.label, at: point, shift: ended.shift)
    }

    /// Escape, or the gesture was taken away
    public func cancelDrag() {
        drag = nil
    }

    /// Where the dragged tile would land right now
    public var plan: DropPlan? {
        if let drag, let point = drag.point {
            return plan(for: drag.subject, at: point, shift: drag.shift)
        }
        return movePlan
    }

    // MARK: Splits

    /// The seams between tiled neighbours, on the layout on screen
    public var splitters: [Splitter] {
        layout.containers.flatMap { container -> [Splitter] in
            let horizontal = container.direction == .horizontal
            let rect = container.rect
            var along = horizontal ? rect.x : rect.y
            let half = Splitter.hitWidth / 2
            return container.children.dropLast().enumerated().map { index, child in
                along += child.length
                let hit =
                    horizontal
                    ? Rect(
                        x: along - half, y: rect.y, width: Splitter.hitWidth, height: rect.height)
                    : Rect(x: rect.x, y: along - half, width: rect.width, height: Splitter.hitWidth)
                return Splitter(
                    containerId: container.nodeId, index: index, horizontal: horizontal,
                    floating: container.floating, z: container.z, position: along, rect: hit)
            }
        }
    }

    private func beginEdit() -> (dashboard: Dashboard, layout: SolvedLayout)? {
        if let editBase { return editBase }
        guard let dashboard else { return nil }
        let base = (dashboard, solve(dashboard))
        editBase = base
        return base
    }

    /// The seam follows the pointer: `delta` is how far it moved from the press, along the seam's
    /// axis. Drawn as a draft, nothing committed yet.
    public func dragSplit(_ splitter: Splitter, by delta: Double) {
        guard let base = beginEdit() else { return }
        draft = resizeSplit(
            base.dashboard, base.layout, splitter.containerId, splitter.index, delta)
    }

    /// Released (`delta`) or cancelled with Escape (nil): one undo step, or nothing
    public func endSplit(_ splitter: Splitter, by delta: Double?) {
        let base = editBase
        editBase = nil
        draft = nil
        guard let base, let delta else { return }
        let layout = base.layout
        commit("Resize Tiles") {
            resizeSplit($0, layout, splitter.containerId, splitter.index, delta)
        }
    }

    // MARK: Floating tiles

    /// A floating tile follows the pointer 1:1. With Shift held, the tiled drop it would make
    /// is shown instead of moving it.
    public func dragFloating(_ id: Id, from rect: Rect, by delta: Point, shift: Bool) {
        guard let base = beginEdit() else { return }
        let moved = Rect(
            x: rect.x + delta.x, y: rect.y + delta.y, width: rect.width, height: rect.height)
        draft = DMDashboard.setFloatingRect(base.dashboard, id, moved)
        movePlan = shift ? tiledPlan(id, at: center(moved)) : nil
    }

    public func endFloatingMove(_ id: Id, from rect: Rect, by delta: Point?, shift: Bool) {
        editBase = nil
        draft = nil
        movePlan = nil
        guard let delta else { return }
        let moved = Rect(
            x: rect.x + delta.x, y: rect.y + delta.y, width: rect.width, height: rect.height)
        let label = "Move \(name(of: id))"
        if shift, case .tiled(let target, _)? = tiledPlan(id, at: center(moved)) {
            commit(label) { try moveToTiled($0, id, target) }
        } else if delta.x != 0 || delta.y != 0 {
            commit(label) {
                DMDashboard.bringToFront(DMDashboard.setFloatingRect($0, id, moved), id)
            }
        }
    }

    private func center(_ rect: Rect) -> Point {
        Point(x: rect.x + rect.width / 2, y: rect.y + rect.height / 2)
    }

    private func tiledPlan(_ id: Id, at point: Point) -> DropPlan? {
        let planned = plan(for: .move(nodeId: id), at: point, shift: true)
        return planned?.target == nil ? nil : planned
    }

    public func dragHandle(_ handle: ResizeHandle, of id: Id, from rect: Rect, by delta: Point) {
        guard let base = beginEdit() else { return }
        draft = DMDashboard.setFloatingRect(base.dashboard, id, handle.resized(rect, by: delta))
    }

    public func endHandle(_ handle: ResizeHandle, of id: Id, from rect: Rect, by delta: Point?) {
        editBase = nil
        draft = nil
        guard let delta else { return }
        let resized = handle.resized(rect, by: delta)
        commit("Resize \(name(of: id))") { DMDashboard.setFloatingRect($0, id, resized) }
    }

    /// The arrow keys move a floating tile a pixel, ten with Shift. One undo step per burst.
    public func nudge(_ id: Id, by delta: Point) {
        guard let zone = layout.zones.first(where: { $0.nodeId == id }), zone.floating else {
            return
        }
        let rect = Rect(
            x: zone.rect.x + delta.x, y: zone.rect.y + delta.y, width: zone.rect.width,
            height: zone.rect.height)
        commit("Move \(name(of: id))", mergeKey: "nudge:\(id.string)") {
            DMDashboard.setFloatingRect($0, id, rect)
        }
    }

    /// The tile settings' X, Y, W and H fields
    public func placeFloating(_ id: Id, at rect: Rect) {
        commit("Move \(name(of: id))") { DMDashboard.setFloatingRect($0, id, rect) }
    }

    // MARK: Tiles

    /// Double-click or Return on a pane entry: tiled after everything else, or floating in the
    /// top left, cascaded so new tiles don't hide each other
    @discardableResult
    public func add(_ item: DashboardItem, label: String) -> Id? {
        guard let dashboard else { return nil }
        let id = newNodeId(dashboard)
        let done: Bool
        if floatingByDefault {
            let size = defaultFloatingSize(item)
            let offset = Double(24 + (dashboard.floating.count % 8) * 16)
            let rect = Rect(x: offset, y: offset, width: size.width, height: size.height)
            done = commit("Add \(label)") { addFloating($0, item, rect) }
        } else {
            done = commit("Add \(label)") { try addTiled($0, item, endTarget($0)) }
        }
        guard done else { return nil }
        selectedId = id
        return id
    }

    public func remove(_ id: Id) {
        let label = "Remove \(name(of: id))"
        commit(label) { removeNode($0, id) }
        if selectedRaw == id { selectedRaw = nil }
    }

    /// The tile settings' Tiled / Floating switch
    public func setFloating(_ id: Id, _ floating: Bool) {
        guard let zone = layout.zones.first(where: { $0.nodeId == id }), zone.floating != floating
        else { return }
        if floating {
            let rect = Rect(
                x: zone.rect.x + 16, y: zone.rect.y + 16, width: min(zone.rect.width, 480),
                height: min(zone.rect.height, 360))
            commit("Float \(name(of: id))") { moveToFloating($0, id, rect) }
        } else {
            commit("Tile \(name(of: id))") { try moveToTiled($0, id, endTarget($0)) }
        }
    }

    public func bringToFront(_ id: Id) {
        commit("Bring to Front") { DMDashboard.bringToFront($0, id) }
    }

    public func sendToBack(_ id: Id) {
        commit("Send to Back") { DMDashboard.sendToBack($0, id) }
    }

    public func setShowTitle(_ id: Id, _ show: Bool) {
        commit(show ? "Show Title" : "Hide Title") {
            updateItem($0, id) { item in
                guard case .sheet(var sheet) = item else { return item }
                sheet.showTitle = show
                return .sheet(sheet)
            }
        }
    }

    /// Typing in a text tile: one undo step per pause
    public func setText(_ id: Id, _ text: String) {
        commit("Edit Text", mergeKey: "text:\(dashboardId.string):\(id.string)") {
            updateItem($0, id) { item in
                guard case .text = item else { return item }
                return .text(JSString(text))
            }
        }
    }

    /// An image tile's picture, as a `data:` URL so the workbook carries it to the web app
    public func setImage(_ id: Id, data: Data, mimeType: String) {
        let url = "data:\(mimeType);base64,\(data.base64EncodedString())"
        commit("Change Image") {
            updateItem($0, id) { item in
                guard case .image(var image) = item else { return item }
                image.src = JSString(url)
                return .image(image)
            }
        }
    }

    public func setImageFit(_ id: Id, _ fit: ImageFit) {
        commit("Change Image Fit") {
            updateItem($0, id) { item in
                guard case .image(var image) = item else { return item }
                image.fit = fit
                return .image(image)
            }
        }
    }

    public func setSize(_ size: DashboardSize) {
        commit("Change Dashboard Size") { setDashboardSize($0, size) }
    }

    // MARK: The pane

    /// Every sheet, in tab order
    public var sheetEntries: [PaneEntry] {
        let workbook = workbook
        return workbook.order.compactMap { findSheet(workbook, $0) }.map { sheet in
            PaneEntry(
                id: "sheet-\(sheet.id.string)", kind: .sheet, label: sheet.name.string,
                item: .sheet(SheetItem(sheetId: sheet.id, fit: .entire, showTitle: true)))
        }
    }

    /// Text, image, blank, a legend and a quick filter. A legend or a filter belongs to a sheet:
    /// the first one on this dashboard that has one.
    public var objectEntries: [PaneEntry] {
        let workbook = workbook
        let onDashboard = layout.zones.compactMap { zone -> Id? in
            if case .sheet(let sheet) = zone.item { return sheet.sheetId }
            return nil
        }
        let candidates = (onDashboard + workbook.order).compactMap { findSheet(workbook, $0) }
        let legendSheet = candidates.first
        let filterSheet = candidates.first { !$0.filters.isEmpty }
        let name = dashboard?.name ?? "Dashboard"
        return [
            PaneEntry(id: "text", kind: .text, label: "Text", item: .text(name)),
            PaneEntry(
                id: "image", kind: .image, label: "Image",
                item: .image(ImageItem(src: "", fit: .fit))),
            PaneEntry(id: "blank", kind: .blank, label: "Blank", item: .blank),
            PaneEntry(
                id: "legend", kind: .legend, label: "Legend",
                item: legendSheet.map { .legend(LegendItem(sheetId: $0.id, encoding: .color)) },
                reason: "Add a sheet first"),
            PaneEntry(
                id: "filter", kind: .filter, label: "Filter",
                item: filterSheet.map { sheet in
                    .filterCard(
                        FilterCardItem(
                            sheetId: sheet.id, filterId: sheet.filters[0].id, display: .multiList,
                            values: .all, showApply: false))
                },
                reason: "Add a filter to a sheet first"),
        ]
    }
}

/// Where a tile goes when it is added without a drag: after everything on the dashboard
nonisolated func endTarget(_ dashboard: Dashboard) -> TiledDropTarget {
    let root = dashboard.root
    if case .container(let container) = root {
        if container.children.isEmpty { return TiledDropTarget(nodeId: root.id, edge: .fill) }
        return TiledDropTarget(
            nodeId: root.id, edge: container.direction == .horizontal ? .right : .bottom)
    }
    return TiledDropTarget(nodeId: root.id, edge: .bottom)
}

// MARK: Quick filters

extension DashboardState {
    /// What a quick filter's members depend on: the card, the sheet's other filters and the
    /// data sources. The filter's own condition is left out, so a click doesn't refetch.
    public func memberKey(_ card: FilterCardItem) -> String {
        let sheet = findSheet(workbook, card.sheetId)
        let others = sheet?.filters.filter { $0.id != card.filterId } ?? []
        return "\(card)|\(others)|\(workbook.dataSources.map(\.id))"
    }

    /// The members a quick filter lists, fetched once per key
    @discardableResult
    public func loadMembers(_ card: FilterCardItem) async -> [Scalar]? {
        let key = memberKey(card)
        if let known = members[key] { return known }
        guard let session, let found = await session.filterMembers(card) else { return nil }
        members[key] = found
        return found
    }
}
