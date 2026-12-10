import DMCore
import DMSpec

// Small steps the chart layouts are built from (port of src/showme/layout.ts). Each one calls a
// spec helper on a scratch workbook that holds just the sheet, so every Show Me change is an
// ordinary user action and gets the same ids as the web.

/// A sheet being rebuilt. `workbook` is replaced after every step.
struct Draft {
    var workbook: Workbook
    let sheetId: Id
    let fields: [Field]

    init(_ sheet: Sheet, fields: [Field]) throws {
        workbook = try scratchWorkbook(sheet, fields)
        sheetId = sheet.id
        self.fields = fields
    }

    var sheet: Sheet { workbook.sheets[0] }

    /// Empty Rows, Columns, Measure Values and the Marks cards, and drop the analytics items
    /// (they belong to the old axes). Pages, filters and the other options stay.
    mutating func clearView() throws {
        for item in sheet.analytics {
            workbook = try removeAnalyticsItem(workbook, sheetId, item.id)
        }

        // Remove one pill at a time: removing an axis measure also removes its own Marks card
        // and the pills on it
        while let next = firstViewPill() {
            workbook = try removeField(workbook, sheetId, next)
        }

        workbook = try setMarkType(workbook, sheetId, .auto)
        workbook = try setSheetOptions(
            workbook, sheetId, SheetOptionsChanges(aggregateMeasures: true))
    }

    private func firstViewPill() -> Id? {
        sheetPills(sheet).first { $0.location.shelfName != .pages }?.pill.id
    }

    /// Put a field somewhere and return the new pill's id
    @discardableResult
    mutating func put(_ fieldId: Id, _ target: ShelfTarget, _ options: NewPill = NewPill()) throws
        -> Id
    {
        let id = nextId("p", taken: sheetIds(sheet))
        var withId = options
        withId.id = id
        workbook = try addFieldToShelf(workbook, sheetId, fieldId, target, withId)
        return id
    }

    /// Put each field on the same target, in order
    @discardableResult
    mutating func putAll(_ fields: some Sequence<Field>, _ target: ShelfTarget) throws -> [Id] {
        try fields.map { try put($0.id, target) }
    }

    /// Measures as Measure Names (on `namesTarget`) and Measure Values (on `valuesTarget`)
    mutating func putMeasureValues(
        _ measures: [Field], names namesTarget: ShelfTarget, values valuesTarget: ShelfTarget
    ) throws {
        try put(GeneratedField.measureNames, namesTarget)
        try put(GeneratedField.measureValues, valuesTarget)
        try putAll(measures, .shelf(.measureValues))
    }

    /// Dimensions as a crosstab: the last one on Columns, the rest on Rows. One goes on Rows.
    mutating func putCrosstab(_ dimensions: [Field]) throws {
        if dimensions.count == 1 {
            try putAll(dimensions, .shelf(.rows))
            return
        }
        try putAll(dimensions.dropLast(), .shelf(.rows))
        try putAll(dimensions.suffix(1), .shelf(.columns))
    }

    /// The first dimension on Color, the rest on Detail
    mutating func putColorAndDetail(_ dimensions: [Field]) throws {
        guard let first = dimensions.first else { return }
        try put(first.id, .marks(encoding: .single(.color)))
        try putAll(dimensions.dropFirst(), .marks(encoding: .list(.detail)))
    }

    mutating func drill(_ pillId: Id) throws {
        workbook = try drillDown(workbook, sheetId, pillId)
    }

    mutating func dualAxis(_ pillId: Id) throws {
        workbook = try setDualAxis(workbook, sheetId, pillId, true)
    }

    /// Give an axis measure its own Marks card with its own mark type
    mutating func ownCard(_ pillId: Id, _ markType: MarkType) throws {
        workbook = try addMeasureLayer(workbook, sheetId, pillId)
        if let layer = sheet.layers.first(where: { $0.pillId == pillId }) {
            workbook = try setMarkType(workbook, sheetId, markType, layerId: layer.id)
        }
    }

    mutating func analytics(_ item: AnalyticsItem) throws {
        workbook = try addAnalyticsItem(workbook, sheetId, item)
    }

    mutating func aggregateMeasures(_ on: Bool) throws {
        workbook = try setSheetOptions(
            workbook, sheetId, SheetOptionsChanges(aggregateMeasures: on))
    }

    /// Set the first card's mark type. Stays Automatic when Automatic already draws that mark,
    /// so the view keeps adapting when the user changes it later.
    mutating func mark(_ markType: ResolvedMarkType) throws {
        let automatic = autoMarkType(sheet, fields: fields)
        let wanted: MarkType =
            automatic == markType ? .auto : MarkType(rawValue: markType.rawValue) ?? .auto
        workbook = try setMarkType(workbook, sheetId, wanted)
    }
}
