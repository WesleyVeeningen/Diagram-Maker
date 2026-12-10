import DMCore
import DMSpec

// Groups (calculations.md §7): a static mapping from a dimension's members to labels (port of
// src/calc/params/groups.ts). It is row-level and compiles to a CASE. Members in no group keep
// their own value (as text), or all go to "Other" when Include Other is on.

public let otherGroupLabel: JSString = "Other"

/// One group's test on `x`. NULL is a member like any other, so it needs IS NULL.
private func membersTest(_ x: String, _ members: [Scalar], _ dataType: DataType) throws -> String? {
    let values = members.filter { $0 != .null }
    var parts: [String] = []
    if !values.isEmpty {
        let list = try values.map { try scalarLiteral($0, dataType: dataType) }
        parts.append("\(x) IN (\(list.joined(separator: ", ")))")
    }
    if values.count < members.count { parts.append("\(x) IS NULL") }
    if parts.isEmpty { return nil }
    return parts.count == 1 ? parts[0] : "(\(parts.joined(separator: " OR ")))"
}

/// The group label of `x` (an SQL expression of type `dataType`), always text. Throws when a
/// member doesn't fit the field's type.
public func groupSql(_ x: String, _ field: GroupField, dataType: DataType) throws -> String {
    var whens: [String] = []
    for group in field.groups {
        if let test = try membersTest(x, group.members, dataType) {
            whens.append("WHEN \(test) THEN \(try stringLiteral(group.label))")
        }
    }
    let otherwise =
        field.includeOther
        ? try stringLiteral(otherGroupLabel)
        : dataType == .string ? x : "CAST(\(x) AS VARCHAR)"
    if whens.isEmpty { return otherwise }
    return "CASE \(whens.joined(separator: " ")) ELSE \(otherwise) END"
}

/// The same mapping in Swift, for tests and the group dialog's preview
public func groupOf(_ value: Scalar, _ field: GroupField) -> JSString? {
    for group in field.groups where group.members.contains(value) { return group.label }
    if field.includeOther { return otherGroupLabel }
    return value == .null ? nil : JSString(scalarText(value))
}

/// Members can only be in one group: the first group wins in SQL, so the dialog moves a member
/// out of its old group when it joins a new one
public func assignMembers(_ groups: [FieldGroup], label: JSString, members: [Scalar])
    -> [FieldGroup]
{
    let picked = Set(members)
    let rest =
        groups
        .map { FieldGroup(label: $0.label, members: $0.members.filter { !picked.contains($0) }) }
        .filter { !$0.members.isEmpty && $0.label != label }
    let kept =
        groups.first(where: { $0.label == label })?.members.filter { !picked.contains($0) } ?? []
    return rest + [FieldGroup(label: label, members: kept + members)]
}

/// Takes members out of whatever group holds them, the dialog's Ungroup. A group left empty is
/// gone.
public func ungroupMembers(_ groups: [FieldGroup], members: [Scalar]) -> [FieldGroup] {
    let picked = Set(members)
    return
        groups
        .map { FieldGroup(label: $0.label, members: $0.members.filter { !picked.contains($0) }) }
        .filter { !$0.members.isEmpty }
}
