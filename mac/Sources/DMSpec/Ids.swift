import DMCore

// Deterministic ids (port of src/spec/ids.ts), so helpers stay pure (no randomness) and tests
// can predict them: the same actions give the same file in both apps.

/// The prefix followed by one more than the highest number already used with that prefix.
/// `nextId("p", ["p1", "p4", "f2"])` is `"p5"`.
public func nextId(_ prefix: String, taken: some Sequence<Id>) -> Id {
    let prefixUnits = Array(prefix.utf16)
    var highest = 0.0
    for id in taken {
        guard id.units.starts(with: prefixUnits) else { continue }
        let rest = id.units.dropFirst(prefixUnits.count)
        // /^\d+$/ : ASCII digits only
        guard !rest.isEmpty, rest.allSatisfy({ $0 >= 0x30 && $0 <= 0x39 }) else { continue }
        // Number(rest): a double, like JavaScript, so a very long run of digits behaves the same
        let number = Double(String(decoding: rest, as: UTF16.self)) ?? 0
        highest = max(highest, number)
    }
    return JSString(prefix + jsString(highest + 1))
}

/// Ids that live inside a sheet: pills, layers, filters and analytics items
public func sheetIds(_ sheet: Sheet) -> [Id] {
    sheetPills(sheet).map(\.pill.id) + sheet.layers.map(\.id) + sheet.filters.map(\.id)
        + sheet.analytics.map(\.id)
}

private func layoutIds(_ node: LayoutNode) -> [Id] {
    switch node {
    case .item(let item): [item.id]
    case .container(let container): [container.id] + container.children.flatMap(layoutIds)
    }
}

/// Ids that live inside a dashboard: layout nodes (tiled and floating) and actions
public func dashboardIds(_ dashboard: Dashboard) -> [Id] {
    layoutIds(dashboard.root) + dashboard.floating.flatMap { layoutIds($0.node) }
        + dashboard.actions.map(\.id)
}
