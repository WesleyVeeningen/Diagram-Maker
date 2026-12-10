import DMCore
import DMSpec

// The "Automatic" mark type: which mark a Marks card draws when its type is `auto` (port of
// src/showme/autoMark.ts). See docs/recon/vizql.md §3 "How Automatic picks a mark". The compiler
// calls this too, so it is the one copy of the rule.

/// A mark type with `auto` taken out: what a card really draws
public enum ResolvedMarkType: String, Hashable, Sendable, CaseIterable {
    case bar, line, area, square, circle, shape, text, map, pie, gantt, polygon

    /// `nil` for `auto`
    public init?(_ markType: MarkType) {
        self.init(rawValue: markType.rawValue)
    }
}

/// Place roles drawn as filled shapes instead of points
private let polygonRoles: [GeoRole] = [.country, .state, .county, .postcode]

func isPolygonGeo(_ field: Field?) -> Bool {
    guard let role = field?.base.geoRole else { return false }
    return polygonRoles.contains(role)
}

/// The spec helpers work on a whole workbook, so wrap the sheet's fields in a small data source
/// of their own (port of `scratchDataSource`, src/showme/selection.ts)
func scratchDataSource(id: Id, fields: [Field]) -> DataSource {
    DataSource(
        id: id, name: "Show Me",
        connection: .file(FileConnection(fileName: "showme.csv", format: .csv, embedded: false)),
        fields: fields, weekStart: .sunday)
}

/// The rules, first match wins. x and y are the innermost pills of Columns and Rows.
/// 1. longitude × latitude                  -> map (a place with polygons on the card) or circle
/// 2. date dimension × continuous measure   -> line
/// 3. continuous × continuous               -> circle
/// 4. continuous on one axis                -> bar
/// 5. no axis, a continuous measure on Color -> square (heat map)
/// 6. anything else                          -> text
///
/// Rule 2 takes discrete dates too (YEAR(Order Date) × SUM(Sales) draws a line, like the
/// reference tool does), and it has to run before rule 3 because a continuous date is an axis.
public func autoMarkType(_ sheet: Sheet, fields: [Field], layerId: Id? = nil) -> ResolvedMarkType {
    let dataSource = scratchDataSource(id: sheet.dataSourceId, fields: fields)
    let layer = sheet.layers.first { $0.id == layerId } ?? sheet.layers[0]
    func resolve(_ pill: Pill?) -> ResolvedPill? {
        pill.flatMap { resolvePill($0, dataSource) }
    }

    // A per-measure card is drawn against its own measure, not the last pill on the shelf
    var x = sheet.columns.last
    var y = sheet.rows.last
    if let pillId = layer.pillId {
        x = sheet.columns.first { $0.id == pillId } ?? x
        y = sheet.rows.first { $0.id == pillId } ?? y
    }
    let inner = (x: resolve(x), y: resolve(y))

    // 1. A map: generated-style longitude on Columns and latitude on Rows (either way round)
    if isLatLong(inner.x, inner.y) || isLatLong(inner.y, inner.x) {
        let onCard = sheetPills(sheet)
            .filter { located in
                if case .marks(let id, _, _) = located.location { return id == layer.id }
                return false
            }
            .map { located in fields.first { $0.id == located.pill.field } }
        return onCard.contains { isPolygonGeo($0) } ? .map : .circle
    }

    // 2. A date against a measure axis
    if (isDate(inner.x) && isMeasureAxis(inner.y)) || (isDate(inner.y) && isMeasureAxis(inner.x)) {
        return .line
    }

    // 3. and 4. Axes
    if isAxis(inner.x) && isAxis(inner.y) { return .circle }
    if isAxis(inner.x) || isAxis(inner.y) { return .bar }

    // 5. Headers only, colored by a measure
    if let color = resolve(layer.encodings.color), color.role == .measure,
        color.kind == .continuous
    {
        return .square
    }

    return .text
}

private func isLatLong(_ longitude: ResolvedPill?, _ latitude: ResolvedPill?) -> Bool {
    longitude?.field?.base.geoRole == .longitude && latitude?.field?.base.geoRole == .latitude
}

private func isDate(_ pill: ResolvedPill?) -> Bool {
    guard let pill else { return false }
    return pill.role == .dimension && isDateType(pill.dataType)
}

/// Continuous pills draw an axis
private func isAxis(_ pill: ResolvedPill?) -> Bool {
    pill?.kind == .continuous
}

/// An axis that isn't a date: a measure or a continuous number dimension
private func isMeasureAxis(_ pill: ResolvedPill?) -> Bool {
    isAxis(pill) && !isDate(pill)
}
