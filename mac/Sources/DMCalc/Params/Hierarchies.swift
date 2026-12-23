import DMCore
import DMSpec

// Hierarchies and drill down / up (calculations.md §9; port of src/calc/params/hierarchies.ts).
// A hierarchy is spec only: an ordered list of fields on the data source. Drilling is a sheet
// change made by the spec helpers `drillDown` / `drillUp` (DMSpec/Helpers/Shelves.swift): down
// adds the next level right after the pill, up removes the deeper levels after it. Dates drill
// through YEAR → QUARTER → MONTH → DAY without a hierarchy of their own.
//
// This file decides which control a pill or header shows, and builds hierarchies the way the
// data pane does: drop a field onto another one.

/// "+" when the next level can be added, "−" when it is already there
public enum DrillControl: String, Hashable, Sendable {
    case down, up
}

private func changes(_ change: () throws -> Workbook, _ workbook: Workbook) -> Bool {
    guard let after = try? change() else { return false }
    return after != workbook
}

/// The control a pill (and the headers it draws) shows, if any
public func drillControl(_ workbook: Workbook, sheetId: Id, pillId: Id) -> DrillControl? {
    guard findSheet(workbook, sheetId) != nil else { return nil }
    if changes({ try drillUp(workbook, sheetId, pillId) }, workbook) { return .up }
    if changes({ try drillDown(workbook, sheetId, pillId) }, workbook) { return .down }
    return nil
}

/// The workbook after a drill in the direction the control shows
public func drill(_ workbook: Workbook, sheetId: Id, pillId: Id) throws -> Workbook {
    switch drillControl(workbook, sheetId: sheetId, pillId: pillId) {
    case .up: try drillUp(workbook, sheetId, pillId)
    case .down: try drillDown(workbook, sheetId, pillId)
    case nil: workbook
    }
}

public func hierarchyOf(_ dataSource: DataSource, _ fieldId: Id) -> Hierarchy? {
    dataSource.hierarchies.first { $0.levels.contains(fieldId) }
}

/// h1, h2, …: the first free one
private func nextHierarchyId(_ dataSource: DataSource) -> Id {
    let taken = Set(dataSource.hierarchies.map(\.id))
    var n = 1
    while taken.contains(JSString("h\(n)")) { n += 1 }
    return JSString("h\(n)")
}

private func withHierarchies(
    _ workbook: Workbook, _ dataSourceId: Id, _ update: ([Hierarchy]) -> [Hierarchy]
) -> Workbook {
    var copy = workbook
    for index in copy.dataSources.indices where copy.dataSources[index].id == dataSourceId {
        copy.dataSources[index].hierarchies = update(copy.dataSources[index].hierarchies)
    }
    return copy
}

/// Takes a field out of whatever hierarchy holds it. A hierarchy left with one level is gone.
private func without(_ hierarchies: [Hierarchy], _ fieldId: Id) -> [Hierarchy] {
    hierarchies
        .map { Hierarchy(id: $0.id, name: $0.name, levels: $0.levels.filter { $0 != fieldId }) }
        .filter { $0.levels.count >= 2 }
}

/// Drop `dragged` onto `target` in the data pane. When `target` is in a hierarchy, `dragged`
/// joins it right below `target`. Otherwise the two make a new hierarchy, target on top. A field
/// is in at most one hierarchy, so `dragged` leaves its old one.
public func dropOnField(
    _ workbook: Workbook, dataSourceId: Id, dragged: Id, target: Id, name: String? = nil
) throws -> Workbook {
    guard let dataSource = findDataSource(workbook, dataSourceId) else {
        throw SpecError("Unknown data source \"\(dataSourceId.string)\"")
    }
    if dragged == target { return workbook }
    for id in [dragged, target] where findField(dataSource, id) == nil {
        throw SpecError("Unknown field \"\(id.string)\"")
    }

    if let existing = hierarchyOf(dataSource, target) {
        let at = existing.levels.firstIndex(of: target) ?? 0
        if at + 1 < existing.levels.count && existing.levels[at + 1] == dragged { return workbook }
        return withHierarchies(workbook, dataSourceId) { hierarchies in
            without(hierarchies, dragged).map { hierarchy in
                guard let index = hierarchy.levels.firstIndex(of: target) else { return hierarchy }
                var levels = hierarchy.levels
                levels.insert(dragged, at: index + 1)
                return Hierarchy(id: hierarchy.id, name: hierarchy.name, levels: levels)
            }
        }
    }

    let targetName = findField(dataSource, target)?.name.string ?? target.string
    let chosen = name?.trimmedName ?? ""
    let hierarchy = Hierarchy(
        id: nextHierarchyId(dataSource),
        name: JSString(chosen.isEmpty ? "\(targetName), Hierarchy" : chosen),
        levels: [target, dragged])
    return withHierarchies(workbook, dataSourceId) { without($0, dragged) + [hierarchy] }
}

public func removeFromHierarchy(_ workbook: Workbook, dataSourceId: Id, fieldId: Id) -> Workbook {
    guard let dataSource = findDataSource(workbook, dataSourceId),
        hierarchyOf(dataSource, fieldId) != nil
    else { return workbook }
    return withHierarchies(workbook, dataSourceId) { without($0, fieldId) }
}

public func renameHierarchy(
    _ workbook: Workbook, dataSourceId: Id, hierarchyId: Id, name: String
) throws -> Workbook {
    let trimmed = name.trimmedName
    if trimmed.isEmpty { throw SpecError("A hierarchy name cannot be empty") }
    return withHierarchies(workbook, dataSourceId) { hierarchies in
        hierarchies.map {
            $0.id == hierarchyId
                ? Hierarchy(id: $0.id, name: JSString(trimmed), levels: $0.levels) : $0
        }
    }
}

public func removeHierarchy(_ workbook: Workbook, dataSourceId: Id, hierarchyId: Id) -> Workbook {
    withHierarchies(workbook, dataSourceId) { $0.filter { $0.id != hierarchyId } }
}
