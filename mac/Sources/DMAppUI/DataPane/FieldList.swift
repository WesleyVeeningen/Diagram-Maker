import DMCore
import DMSpec
import Foundation

// What the data pane lists (port of the pure parts of src/ui/shell/DataPane.tsx and
// src/ui/data-pane/tree.ts): visible fields split into Dimensions and Measures, filtered by the
// search, with hierarchies folded where their first level would be.

public enum FieldTreeItem: Hashable, Sendable {
    case field(Field)
    case hierarchy(Hierarchy, levels: [Field])
}

public struct FieldSections: Hashable, Sendable {
    public var dimensions: [FieldTreeItem]
    public var measures: [FieldTreeItem]
    public var parameters: [Parameter]
    /// Fields per section, as the headings count them
    public var dimensionCount: Int
    public var measureCount: Int
}

/// Hierarchies sit where their first shown level would be. A hierarchy none of whose levels is
/// shown (hidden, or filtered out by the search) is left out.
public func treeItems(_ fields: [Field], _ dataSource: DataSource) -> [FieldTreeItem] {
    let shown = Dictionary(fields.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var placed = Set<Id>()
    var items: [FieldTreeItem] = []
    for field in fields where !placed.contains(field.id) {
        guard let hierarchy = dataSource.hierarchies.first(where: { $0.levels.contains(field.id) })
        else {
            items.append(.field(field))
            continue
        }
        let levels = hierarchy.levels.compactMap { shown[$0] }
        for level in levels { placed.insert(level.id) }
        items.append(.hierarchy(hierarchy, levels: levels))
    }
    return items
}

/// The sections of the data pane for a search. The search matches field names, ignoring case.
public func fieldSections(_ dataSource: DataSource, parameters: [Parameter], search: String)
    -> FieldSections
{
    let query = search.trimmingCharacters(in: .whitespaces).lowercased()
    let shown = dataSource.fields.filter { field in
        field.base.hidden != true
            && (query.isEmpty || field.name.string.lowercased().contains(query))
    }
    let dimensions = shown.filter { $0.role == .dimension }
    let measures = shown.filter { $0.role == .measure }
    let matchingParameters = parameters.filter {
        query.isEmpty || $0.name.string.lowercased().contains(query)
    }
    return FieldSections(
        dimensions: treeItems(dimensions, dataSource), measures: treeItems(measures, dataSource),
        parameters: matchingParameters, dimensionCount: dimensions.count,
        measureCount: measures.count)
}
