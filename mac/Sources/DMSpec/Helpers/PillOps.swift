import DMCore

// Low-level pill edits on one sheet (port of src/spec/helpers/pillOps.ts): map, insert and tidy
// up. Used by the public helpers.

/// Where to put a pill. Without an index it goes at the end. Without a layer it goes on the
/// first Marks card.
public enum ShelfTarget: Hashable, Sendable {
    case shelf(ShelfName, index: Int? = nil)
    case marks(encoding: EncodingName, layerId: Id? = nil, index: Int? = nil)

    public var index: Int? {
        switch self {
        case .shelf(_, let index): index
        case .marks(_, _, let index): index
        }
    }
}

typealias PillUpdate = (Pill, PillLocation) -> Pill?

/// Map over one list of pills. `nil` removes the pill.
private func mapList(_ list: [Pill], _ update: PillUpdate, _ locate: (Int) -> PillLocation)
    -> [Pill]
{
    var result: [Pill] = []
    for (index, pill) in list.enumerated() {
        if let next = update(pill, locate(index)) { result.append(next) }
    }
    return result
}

private func mapLayer(_ layer: MarksLayer, _ update: PillUpdate) -> MarksLayer {
    var copy = layer
    for encoding in SingleEncoding.allCases {
        guard let pill = layer.encodings[single: encoding] else { continue }
        copy.encodings[single: encoding] = update(
            pill, .marks(layerId: layer.id, encoding: .single(encoding), index: 0))
    }
    for encoding in ListEncoding.allCases {
        copy.encodings[list: encoding] = mapList(layer.encodings[list: encoding], update) {
            .marks(layerId: layer.id, encoding: .list(encoding), index: $0)
        }
    }
    return copy
}

/// Run `update` on every pill of the sheet
func mapPills(_ sheet: Sheet, _ update: PillUpdate) -> Sheet {
    var copy = sheet
    for shelf in ShelfName.allCases {
        copy = copy.setPills(
            mapList(sheet.pills(on: shelf), update) { .shelf(shelf, index: $0) }, on: shelf)
    }
    copy.layers = sheet.layers.map { mapLayer($0, update) }
    return copy
}

func updatePill(_ sheet: Sheet, _ pillId: Id, _ update: (Pill) -> Pill) -> Sheet {
    mapPills(sheet) { pill, _ in pill.id == pillId ? update(pill) : pill }
}

func removePillById(_ sheet: Sheet, _ pillId: Id) -> Sheet {
    mapPills(sheet) { pill, _ in pill.id == pillId ? nil : pill }
}

private func insertAt(_ list: [Pill], _ item: Pill, _ index: Int?) -> [Pill] {
    let at = index.map { max(0, min($0, list.count)) } ?? list.count
    return Array(list[..<at]) + [item] + Array(list[at...])
}

/// Put a pill at a target. A single-slot encoding (color, size, ...) replaces what was there.
func insertPill(_ sheet: Sheet, _ pill: Pill, _ target: ShelfTarget) throws -> Sheet {
    switch target {
    case .shelf(let shelf, let index):
        return sheet.setPills(insertAt(sheet.pills(on: shelf), pill, index), on: shelf)
    case .marks(let encoding, let layerId, let index):
        let layerId = layerId ?? sheet.layers[0].id
        guard let position = sheet.layers.firstIndex(where: { $0.id == layerId }) else {
            throw SpecError(
                "Unknown marks layer \"\(quoted(layerId))\" on sheet \"\(quoted(sheet.id))\"")
        }
        var copy = sheet
        switch encoding {
        case .list(let list):
            copy.layers[position].encodings[list: list] = insertAt(
                sheet.layers[position].encodings[list: list], pill, index)
        case .single(let single):
            copy.layers[position].encodings[single: single] = pill
        }
        return copy
    }
}

/// Keep a sheet consistent after pills moved or disappeared:
/// - a per-measure Marks card whose measure left Rows/Columns goes away
/// - dual axis only stays on a continuous pill right after another continuous pill
func cleanUpSheet(_ sheet: Sheet, _ dataSource: DataSource) -> Sheet {
    func isContinuous(_ pill: Pill?) -> Bool {
        guard let pill else { return false }
        return resolvePill(pill, dataSource)?.kind == .continuous
    }

    var cleaned = mapPills(sheet) { pill, location in
        guard pill.dualAxis != nil else { return pill }
        if case .shelf(let shelf, let index) = location, shelf == .rows || shelf == .columns {
            let pills = sheet.pills(on: shelf)
            let previous = index >= 1 && index - 1 < pills.count ? pills[index - 1] : nil
            if isContinuous(previous) && isContinuous(pill) { return pill }
        }
        return pill.removing(.dualAxis)
    }

    let onAxisShelf = Set((sheet.rows + sheet.columns).map(\.id))
    cleaned.layers = cleaned.layers.enumerated().filter { index, layer in
        index == 0 || layer.pillId == nil || onAxisShelf.contains(layer.pillId!)
    }.map(\.element)
    return cleaned
}
