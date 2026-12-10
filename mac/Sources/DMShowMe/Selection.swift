import DMCore
import DMSpec

// What Show Me looks at: the fields already in the view plus the fields selected in the data
// pane, sorted into dimensions, dates, geographic fields and measures (port of
// src/showme/selection.ts).

/// Geographic roles that name a place (and get generated latitude/longitude in a real map)
private let placeRoles: [GeoRole] = [.country, .state, .county, .city, .postcode]

public struct Selection: Hashable, Sendable {
    /// Every dimension, dates and geographic fields included, in the order they were found
    public var dimensions: [Field]
    /// The date dimensions (also in `dimensions`)
    public var dates: [Field]
    /// The geographic dimensions (also in `dimensions`)
    public var geos: [Field]
    public var measures: [Field]
}

func isDateDimension(_ field: Field) -> Bool {
    field.role == .dimension && isDateType(field.dataType)
}

func isGeoDimension(_ field: Field) -> Bool {
    guard field.role == .dimension, let role = field.base.geoRole else { return false }
    return placeRoles.contains(role)
}

func isLatLong(_ field: Field) -> Bool {
    field.base.geoRole == .latitude || field.base.geoRole == .longitude
}

/// The fields Show Me counts: the ones in the view (Rows, Columns, the Marks cards and Measure
/// Values, not Pages) followed by the selected ones. Each field counts once and by its own role,
/// so CNT(Customer) still counts as a dimension.
public func collectFields(_ selected: [FieldId], _ sheet: Sheet, _ fields: [Field]) -> [Field] {
    let inView = sheetPills(sheet)
        .filter { $0.location.shelfName != .pages }
        .map(\.pill.field)

    var result: [Field] = []
    for id in inView + selected {
        if isGeneratedField(id) { continue }
        if result.contains(where: { $0.id == id }) { continue }
        if let field = fields.first(where: { $0.id == id }) { result.append(field) }
    }
    return result
}

public func classify(_ fields: [Field]) -> Selection {
    Selection(
        dimensions: fields.filter { $0.role == .dimension && !isLatLong($0) },
        dates: fields.filter(isDateDimension),
        geos: fields.filter(isGeoDimension),
        // Latitude and longitude place marks on a map; they don't count as measures
        measures: fields.filter { $0.role == .measure && !isLatLong($0) })
}

/// A workbook around one sheet and its fields, for the spec helpers
func scratchWorkbook(_ sheet: Sheet, _ fields: [Field]) throws -> Workbook {
    var workbook = try addDataSource(
        createWorkbook(), scratchDataSource(id: sheet.dataSourceId, fields: fields))
    workbook.sheets = [sheet]
    workbook.order = [sheet.id]
    return workbook
}
