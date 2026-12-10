import DMCore

// Dashboard helpers (port of src/spec/helpers/dashboards.ts). Layout editing (dropping tiles,
// resizing) lives in DMDashboard; these cover creating dashboards, actions and keeping
// references valid.

public struct NewDashboard: Hashable, Sendable {
    public var id: Id?
    public var name: JSString?
    public var size: DashboardSize?

    public init(id: Id? = nil, name: JSString? = nil, size: DashboardSize? = nil) {
        self.id = id
        self.name = name
        self.size = size
    }
}

/// A dashboard with an empty vertical container as its tiled root, added to the tab order
public func addDashboard(_ workbook: Workbook, _ options: NewDashboard = NewDashboard()) throws
    -> Workbook
{
    let taken =
        workbook.sheets.map(\.id) + workbook.dashboards.map(\.id)
        + (workbook.stories ?? []).map(\.id)
    let id = options.id ?? nextId("dashboard", taken: taken)
    if taken.contains(id) { throw SpecError("Id \"\(quoted(id))\" is already used") }

    let dashboard = Dashboard(
        id: id, name: options.name ?? JSString("Dashboard \(workbook.dashboards.count + 1)"),
        size: options.size ?? .automatic,
        root: .container(
            LayoutContainer(
                id: "n1", direction: .vertical, distributeEvenly: false, children: [])))
    var copy = workbook
    copy.dashboards.append(dashboard)
    copy.order.append(id)
    return copy
}

/// Add an action. The id is made up when `id` isn't given; the id inside `action` is then
/// ignored, so a caller can build the action with any placeholder id.
public func addAction(
    _ workbook: Workbook, _ dashboardId: Id, _ action: Action, id: Id? = nil
) throws -> Workbook {
    let dashboard = try getDashboard(workbook, dashboardId)
    let taken = dashboardIds(dashboard)
    let chosen = id ?? nextId("action", taken: taken)
    if taken.contains(chosen) {
        throw SpecError("Id \"\(quoted(chosen))\" is already used on \"\(quoted(dashboardId))\"")
    }
    var added = action
    added.base.id = chosen
    return try updateDashboard(workbook, dashboardId) { dashboard in
        var copy = dashboard
        copy.actions.append(added)
        return copy
    }
}

public func removeAction(_ workbook: Workbook, _ dashboardId: Id, _ actionId: Id) throws
    -> Workbook
{
    let dashboard = try getDashboard(workbook, dashboardId)
    guard dashboard.actions.contains(where: { $0.id == actionId }) else {
        throw SpecError("Unknown action \"\(quoted(actionId))\" on \"\(quoted(dashboardId))\"")
    }
    // Filters the action wrote on its targets go with it
    let withoutAction = try updateDashboard(workbook, dashboardId) { dashboard in
        var copy = dashboard
        copy.actions.removeAll { $0.id == actionId }
        return copy
    }
    return removeActionFilters(withoutAction, [actionId])
}

/// Drop every sheet filter written by these actions
public func removeActionFilters(_ workbook: Workbook, _ actionIds: [Id]) -> Workbook {
    var copy = workbook
    for index in copy.sheets.indices {
        copy.sheets[index].filters.removeAll { filter in
            filter.origin.map { actionIds.contains($0.actionId) } ?? false
        }
    }
    return copy
}

/// Remove matching items from a layout tree. Containers left empty are removed too, except the
/// root. Returns the same node when nothing matched.
private func pruneLayout(_ node: LayoutNode, _ remove: (DashboardItem) -> Bool) -> LayoutNode? {
    switch node {
    case .item(let item):
        return remove(item.item) ? nil : node
    case .container(var container):
        let children = container.children.compactMap { pruneLayout($0, remove) }
        if children == container.children { return node }
        if children.isEmpty { return nil }
        container.children = children
        return .container(container)
    }
}

/// Remove every tile (tiled or floating) whose item matches, on every dashboard
public func removeDashboardItems(_ workbook: Workbook, _ remove: (DashboardItem) -> Bool)
    -> Workbook
{
    var copy = workbook
    for index in copy.dashboards.indices {
        var dashboard = copy.dashboards[index]
        // Keep an empty root container rather than no root at all
        if let pruned = pruneLayout(dashboard.root, remove) {
            dashboard.root = pruned
        } else if case .container(var container) = dashboard.root {
            container.children = []
            dashboard.root = .container(container)
        } else {
            dashboard.root = .container(
                LayoutContainer(
                    id: dashboard.root.id, direction: .vertical, distributeEvenly: false,
                    children: []))
        }
        dashboard.floating = dashboard.floating.compactMap { floating in
            guard let node = pruneLayout(floating.node, remove) else { return nil }
            var kept = floating
            kept.node = node
            return kept
        }
        copy.dashboards[index] = dashboard
    }
    return copy
}
