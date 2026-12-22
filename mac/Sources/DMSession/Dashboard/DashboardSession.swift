import DMCompiler
import DMCore
import DMDashboard
import DMSpec

// Dashboards in the session (port of src/ui/dashboard/commands.ts and the per-zone pipelines of
// ZoneContent.tsx): new dashboards, which tab is on screen, and one view per sheet tile.

extension WorkbookSession {
    /// The dashboard on screen, if a dashboard tab is active
    public var activeDashboard: Dashboard? {
        activeDashboardId.flatMap { id in workbook.dashboards.first { $0.id == id } }
    }

    /// Shows a dashboard. Like switching sheets, not an undo step.
    public func selectDashboard(_ id: Id) {
        guard workbook.dashboards.contains(where: { $0.id == id }) else { return }
        activeDashboardId = id
    }

    /// An empty automatic dashboard after the last tab, shown at once. One undo step.
    @discardableResult
    public func newDashboard() -> Id? {
        let result = dispatch(
            Command(
                "New Dashboard", apply: { try addDashboard($0) },
                select: { $0.dashboards.last?.id }))
        return result == .changed ? activeDashboardId : nil
    }

    /// The editor state of a dashboard, made on first ask and kept with the session, so a
    /// selection survives switching tabs
    public func dashboardState(for dashboardId: Id) -> DashboardState {
        if let state = dashboardStates[dashboardId] { return state }
        let state = DashboardState(dashboardId: dashboardId, session: self)
        dashboardStates[dashboardId] = state
        return state
    }

    /// The view a tile draws: its own pipeline for its sheet, at its own size. A tile that
    /// shows no sheet has none. Views of the same query share one DuckDB run, and a change that
    /// leaves a tile's sheet alone leaves its result alone.
    public func tileView(_ tile: TileRef) -> SheetView? {
        guard let dashboard = workbook.dashboards.first(where: { $0.id == tile.dashboardId }),
            let located = locateNode(dashboard, tile.nodeId),
            case .item(let item) = located.node,
            let sheetId = tileSheetId(item.item)
        else { return nil }
        let key = ViewKey(sheetId: sheetId, tile: tile)
        if let view = views[key] { return view }
        let view = SheetView(sheetId: sheetId, tile: tile, viewport: defaultViewport)
        views[key] = view
        update(view)
        return view
    }

    /// The tile still exists and still draws this sheet
    func hasSheetTile(_ tile: TileRef, sheetId: Id) -> Bool {
        guard let dashboard = workbook.dashboards.first(where: { $0.id == tile.dashboardId }),
            let located = locateNode(dashboard, tile.nodeId),
            case .item(let item) = located.node
        else { return false }
        return tileSheetId(item.item) == sheetId
    }

    /// The members a quick filter offers, from DuckDB: every value of its field that its
    /// relevance setting lets through. Nil when the data isn't loaded or the field can't be read.
    public func filterMembers(_ card: FilterCardItem) async -> [Scalar]? {
        guard let sheet = findSheet(workbook, card.sheetId),
            let filter = sheet.filters.first(where: { $0.id == card.filterId })
        else { return nil }
        let relevance: DomainRelevance =
            switch card.values {
            case .all: .all
            case .context: .context
            case .relevant: .relevant
            }
        // The filter cards' own cache and dedupe (#138)
        let domain = await filterDomain(
            for: filter, sheetId: sheet.id, need: .members, relevance: relevance)
        return domain.status == .ready ? domain.members : nil
    }

    /// A click on a quick filter's checkbox: keep or drop one member of its list. One undo step.
    @discardableResult
    public func toggleFilterMember(_ card: FilterCardItem, _ member: Scalar, all: [Scalar])
        -> Bool
    {
        guard let sheet = findSheet(workbook, card.sheetId),
            let filter = sheet.filters.first(where: { $0.id == card.filterId }),
            case .list(let list) = filter.condition
        else { return false }
        var kept = Set(all.filter { list.exclude != list.values.contains($0) })
        if kept.contains(member) { kept.remove(member) } else { kept.insert(member) }
        // Stay an include list, like a fresh quick filter, in the members' own order
        let condition = ListCondition(values: all.filter { kept.contains($0) }, exclude: false)
        return apply("Filter \(filterTitle(card))", select: nil) { workbook in
            try setFilterCondition(workbook, card.sheetId, card.filterId, .list(condition))
        }
    }

    /// The caption of a quick filter: its field's name
    public func filterTitle(_ card: FilterCardItem) -> String {
        guard let sheet = findSheet(workbook, card.sheetId),
            let filter = sheet.filters.first(where: { $0.id == card.filterId })
        else { return "Filter" }
        let dataSource = findDataSource(workbook, sheet.dataSourceId)
        let field = dataSource.flatMap { findField($0, filter.field) }
        return field?.base.name.string ?? filter.field.string
    }
}
