import DMCore
import DMSpec

// Workbook-level dashboard edits the spec helpers don't have: change one dashboard, rename it,
// remove it (port of src/dashboard/workbook.ts). Pure; an equal workbook comes back when nothing
// changed.

public func updateDashboardIn(
    _ workbook: Workbook, _ dashboardId: Id, _ update: (Dashboard) -> Dashboard
) throws -> Workbook {
    guard let index = workbook.dashboards.firstIndex(where: { $0.id == dashboardId }) else {
        throw SpecError("Unknown dashboard \"\(dashboardId.string)\"")
    }
    var next = workbook
    next.dashboards[index] = update(workbook.dashboards[index])
    return next
}

public func renameDashboard(_ workbook: Workbook, _ dashboardId: Id, _ name: JSString) throws
    -> Workbook
{
    if name.isBlank { throw SpecError("A dashboard name cannot be empty") }
    return try updateDashboardIn(workbook, dashboardId) { dashboard in
        var next = dashboard
        next.name = name
        return next
    }
}

/// Removes the dashboard and the filters its actions wrote on sheets
public func removeDashboard(_ workbook: Workbook, _ dashboardId: Id) throws -> Workbook {
    guard let dashboard = workbook.dashboards.first(where: { $0.id == dashboardId }) else {
        throw SpecError("Unknown dashboard \"\(dashboardId.string)\"")
    }
    let actionIds = Set(dashboard.actions.map(\.id))
    var next = workbook
    for index in next.sheets.indices {
        next.sheets[index].filters.removeAll { filter in
            guard let origin = filter.origin else { return false }
            return actionIds.contains(origin.actionId)
        }
    }
    next.dashboards.removeAll { $0.id == dashboardId }
    next.order.removeAll { $0 == dashboardId }
    return next
}
