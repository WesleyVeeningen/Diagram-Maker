import DMCore
import DMSpec

// New bin, group and set fields, with the properties Tableau gives them: all three are discrete
// dimensions (port of src/calc/params/fields.ts). Add them with DMSpec's `addField`, which picks
// the id.

/// "Sales (bin)", or "Sales (bin) 2" when that name is taken
public func freeFieldName(_ dataSource: DataSource, _ base: String) -> String {
    let taken = Set(dataSource.fields.map { $0.name.string.lowercased() })
    if !taken.contains(base.lowercased()) { return base }
    var n = 2
    while taken.contains("\(base) \(n)".lowercased()) { n += 1 }
    return "\(base) \(n)"
}

/// What `addField` would refuse about a name, as a sentence for a dialog
public func fieldNameError(_ dataSource: DataSource, _ name: String, exceptId: Id? = nil)
    -> String?
{
    let trimmed = name.trimmedName
    if trimmed.isEmpty { return "Give the field a name" }
    let clash = dataSource.fields.contains {
        $0.name == JSString(trimmed) && $0.id != exceptId
    }
    return clash ? "A field called “\(trimmed)” already exists" : nil
}

private func dimensionBase(_ name: String, _ dataType: DataType) -> FieldBase {
    FieldBase(
        id: .empty, name: JSString(name.trimmedName), dataType: dataType, role: .dimension,
        kind: .discrete, defaultAggregation: .count)
}

public func canBin(_ field: Field) -> Bool {
    switch field {
    case .set, .bin: false
    default: field.dataType == .integer || field.dataType == .float
    }
}

public func newBinField(of: Field, size: ParameterOr<Double>, name: String) -> Field {
    // Whole sizes of a whole-number field give whole-number bins
    var whole = false
    if of.dataType == .integer, case .value(let number) = size, number == number.rounded() {
        whole = true
    }
    return .bin(
        BinField(base: dimensionBase(name, whole ? .integer : .float), of: of.id, size: size))
}

public func canGroup(_ field: Field) -> Bool {
    if case .set = field { return false }
    return field.role == .dimension
}

public func newGroupField(of: Field, groups: [FieldGroup], includeOther: Bool, name: String)
    -> Field
{
    .group(
        GroupField(
            base: dimensionBase(name, .string), of: of.id,
            groups: groups.filter { !$0.members.isEmpty }, includeOther: includeOther))
}

public func canMakeSet(_ field: Field) -> Bool {
    if case .set = field { return false }
    return field.role == .dimension
}

public func newSetField(of: Field, definition: SetDefinition, name: String) -> Field {
    .set(SetField(base: dimensionBase(name, .boolean), of: of.id, definition: definition))
}
