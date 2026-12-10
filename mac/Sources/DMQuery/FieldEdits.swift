import DMCore
import DMSpec

// What the user can do to a field in the data pane: rename, hide, change type, change role (port
// of src/data/fields.ts). Pure functions on a DataSource that return a new one. After a type
// change, call `DuckDBEngine.refreshView` so the SQL view casts the column.

private func fieldIndex(_ dataSource: DataSource, _ fieldId: Id) throws -> Int {
    guard let index = dataSource.fields.firstIndex(where: { $0.id == fieldId }) else {
        throw SpecError("Field \"\(fieldId.string)\" does not exist")
    }
    return index
}

private func changeField(
    _ dataSource: DataSource, _ fieldId: Id, _ update: (inout Field) throws -> Void
) throws -> DataSource {
    let index = try fieldIndex(dataSource, fieldId)
    var next = dataSource
    try update(&next.fields[index])
    return next
}

private func isNumber(_ dataType: DataType) -> Bool { dataType == .integer || dataType == .float }

/// Names are what formulas refer to (`[Sales]`), so they must be unique per data source
public func renameField(_ dataSource: DataSource, _ fieldId: Id, _ name: String) throws
    -> DataSource
{
    let trimmed = JSString(trimmedJSName(name))
    if trimmed.isEmpty { throw SpecError("A field name cannot be empty") }
    if dataSource.fields.contains(where: { $0.name == trimmed && $0.id != fieldId }) {
        throw SpecError("A field called \"\(trimmed.string)\" already exists")
    }
    return try changeField(dataSource, fieldId) { $0.base.name = trimmed }
}

/// Hidden fields leave the data pane but keep working in calcs and views that use them
public func setFieldHidden(_ dataSource: DataSource, _ fieldId: Id, _ hidden: Bool) throws
    -> DataSource
{
    try changeField(dataSource, fieldId) { $0.base.hidden = hidden ? true : nil }
}

/// "Change Data Type". Only for columns: a calc's type comes from its formula. Values that
/// don't convert become null (the view uses `TRY_CAST`).
public func setFieldDataType(_ dataSource: DataSource, _ fieldId: Id, _ dataType: DataType) throws
    -> DataSource
{
    let index = try fieldIndex(dataSource, fieldId)
    guard case .column(let field) = dataSource.fields[index] else {
        throw SpecError(
            "Only the type of a column can be changed, not of a \(sourceName(dataSource.fields[index]))"
        )
    }
    // Casting rules (data-and-fields.md §4.1): a boolean never becomes a date
    if field.base.dataType == .boolean && (dataType == .date || dataType == .datetime) {
        throw SpecError("A boolean cannot be changed into a date")
    }
    return try changeField(dataSource, fieldId) { field in
        var base = field.base
        base.dataType = dataType

        // Text and booleans can't be added up, so a measure turned into text becomes a
        // dimension, like in Tableau
        if base.role == .measure && !canBeContinuous(dataType) { base.role = .dimension }
        if base.role == .dimension {
            base.defaultAggregation = defaultDimensionAggregation(dataType)
            if !canBeContinuous(dataType) { base.kind = .discrete }
        } else if !isNumber(dataType) {
            // A date measure: SUM and AVG mean nothing for dates
            base.defaultAggregation = .max
        }

        // Latitude and longitude only make sense on numbers
        let latLong = base.geoRole == .latitude || base.geoRole == .longitude
        if latLong && !isNumber(dataType) { base.geoRole = nil }
        field.base = base
    }
}

/// "Convert to Dimension / Measure". The kind follows the role. Text or a boolean turned into a
/// measure is counted, and a number dimension turned into a measure is summed again.
public func setFieldRole(_ dataSource: DataSource, _ fieldId: Id, _ role: Role) throws
    -> DataSource
{
    try changeField(dataSource, fieldId) { field in
        var base = field.base
        base.role = role
        if role == .dimension {
            base.kind = .discrete
        } else {
            var aggregation = base.defaultAggregation
            if isNumber(base.dataType) && aggregation == .countd { aggregation = .sum }
            if !canBeContinuous(base.dataType, aggregation: aggregation) { aggregation = .count }
            base.kind = .continuous
            base.defaultAggregation = aggregation
        }
        field.base = base
    }
}

private func sourceName(_ field: Field) -> String {
    switch field {
    case .column: "column"
    case .calc: "calc"
    case .group: "group"
    case .bin: "bin"
    case .set: "set"
    }
}

/// JavaScript's `trim()`: white space, line terminators and the byte order mark
private func trimmedJSName(_ name: String) -> String {
    var scalars = name.unicodeScalars[...]
    func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F,
            0x3000, 0xFEFF:
            true
        default: false
        }
    }
    while let first = scalars.first, isSpace(first) { scalars.removeFirst() }
    while let last = scalars.last, isSpace(last) { scalars.removeLast() }
    return String(String.UnicodeScalarView(scalars))
}
