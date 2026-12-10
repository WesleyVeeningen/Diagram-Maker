import DMCore
import DMSpec

// Sets (calculations.md §6): a subset of one dimension's members (port of
// src/calc/params/sets.ts). In the view a set is a row-level boolean, shown as In / Out:
//
// - fixed:     <dim> IN (<members>), never NULL
// - condition: a step 4 CTE over ctx with the members whose aggregate passes, and the membership
//   test EXISTS (... IS NOT DISTINCT FROM <dim>), so a NULL member can be In
// - topN:      the same CTE, ordered by the aggregate and cut at N (N can be a parameter). Ties go
//   to the member that sorts first, like the Top N filter.
// - combined:  the two membership tests joined with OR / AND / AND NOT
//
// The compiler gives this file the SQL of fields and aggregates through `SetEnv`, so this file
// never needs to know which stage it is in.

public let inLabel: JSString = "In"
public let outLabel: JSString = "Out"

/// The column of a set CTE that holds the members
public let setMemberColumn = "m"
private let ctePrefix = "$set_"

/// The CTE that holds a computed set's members
public func setCteName(_ setId: Id) -> JSString {
    JSString(ctePrefix) + setId
}

/// Set ids whose CTE the SQL reads. The names are quoted identifiers, so a string literal can't be
/// mistaken for one (it would be single-quoted). In first-seen order, each once.
public func setCtesReadBy(_ sql: String) -> [Id] {
    let units = Array(sql.utf16)
    let marker = Array("\"$set_".utf16)
    var ids: [Id] = []
    var index = 0
    while index + marker.count <= units.count {
        guard units[index..<index + marker.count].elementsEqual(marker) else {
            index += 1
            continue
        }
        // Read up to the closing quote; "" inside is one quote
        var cursor = index + marker.count
        var name: [UInt16] = []
        var closed = false
        while cursor < units.count {
            if units[cursor] == 0x22 {
                if cursor + 1 < units.count && units[cursor + 1] == 0x22 {
                    name.append(0x22)
                    cursor += 2
                    continue
                }
                closed = true
                break
            }
            name.append(units[cursor])
            cursor += 1
        }
        if closed && !name.isEmpty {
            let id = JSString(units: name)
            if !ids.contains(id) { ids.append(id) }
            index = cursor + 1
        } else {
            index += 1
        }
    }
    return ids
}

public func isComputedSet(_ set: SetField) -> Bool {
    switch set.definition {
    case .condition, .topN: true
    case .fixed, .combined: false
    }
}

/// What sets read, given by the compiler
public struct SetEnv {
    public var parameters: [Parameter]
    public var findSet: (Id) -> SetField?
    /// One row's value of the field the set is on, and its type
    public var dimension: (Id) -> Result<(sql: String, dataType: DataType), ParamError>
    /// An aggregate of a field per member, like `SUM("sales")`
    public var aggregate: (Id, Aggregation) -> Result<String, ParamError>
    /// A boolean formula per member, like `SUM([Sales]) > 600`. Must aggregate.
    public var formula: (JSString) -> Result<String, ParamError>

    public init(
        parameters: [Parameter], findSet: @escaping (Id) -> SetField?,
        dimension: @escaping (Id) -> Result<(sql: String, dataType: DataType), ParamError>,
        aggregate: @escaping (Id, Aggregation) -> Result<String, ParamError>,
        formula: @escaping (JSString) -> Result<String, ParamError>
    ) {
        self.parameters = parameters
        self.findSet = findSet
        self.dimension = dimension
        self.aggregate = aggregate
        self.formula = formula
    }
}

private func fixedTest(_ x: String, _ members: [Scalar], _ dataType: DataType) throws -> String {
    let values = members.filter { $0 != .null }
    var parts: [String] = []
    if !values.isEmpty {
        let list = try values.map { try scalarLiteral($0, dataType: dataType) }
        parts.append("COALESCE(\(x) IN (\(list.joined(separator: ", "))), FALSE)")
    }
    if values.count < members.count { parts.append("\(x) IS NULL") }
    if parts.isEmpty { return "FALSE" }
    return parts.count == 1 ? parts[0] : "(\(parts.joined(separator: " OR ")))"
}

private func quoted(_ name: JSString) -> String {
    var units: [UInt16] = [0x22]
    for unit in name.units {
        if unit == 0x22 { units.append(0x22) }
        units.append(unit)
    }
    units.append(0x22)
    return JSString(units: units).string
}

private func computedTest(_ x: String, _ setId: Id) -> String {
    let m = quoted(JSString(setMemberColumn))
    return
        "EXISTS (SELECT 1 FROM \(quoted(setCteName(setId))) WHERE \(m) IS NOT DISTINCT FROM \(x))"
}

/// The row-level In/Out test of a set: TRUE or FALSE, never NULL
public func setMembershipSql(_ set: SetField, _ env: SetEnv, seen: [Id] = []) -> Result<
    String, ParamError
> {
    let name = set.base.name.string
    if seen.contains(set.base.id) {
        return .failure(ParamError("Set \"\(name)\" is combined with itself"))
    }
    if case .combined(let combined) = set.definition {
        var parts: [String] = []
        for id in [combined.left, combined.right] {
            guard let inner = env.findSet(id) else {
                return .failure(ParamError("Set \"\(name)\" combines a missing set"))
            }
            guard inner.of == set.of else {
                return .failure(ParamError("Set \"\(name)\" combines sets on different fields"))
            }
            switch setMembershipSql(inner, env, seen: seen + [set.base.id]) {
            case .failure(let error): return .failure(error)
            case .success(let test): parts.append(test)
            }
        }
        let (left, right) = (parts[0], parts[1])
        let test =
            switch combined.op {
            case .union: "(\(left) OR \(right))"
            case .intersect: "(\(left) AND \(right))"
            case .leftExcept: "(\(left) AND NOT \(right))"
            case .rightExcept: "(\(right) AND NOT \(left))"
            }
        return .success(test)
    }

    let dimension: (sql: String, dataType: DataType)
    switch env.dimension(set.of) {
    case .failure(let error): return .failure(ParamError("Set \"\(name)\": \(error.message)"))
    case .success(let value): dimension = value
    }
    if case .fixed(let members) = set.definition {
        do {
            return .success(try fixedTest(dimension.sql, members, dimension.dataType))
        } catch {
            return .failure(ParamError("Set \"\(name)\": \(error)"))
        }
    }
    return .success(computedTest(dimension.sql, set.base.id))
}

private func comparisonSql(_ op: Comparison) -> String {
    switch op {
    case .equal: "="
    case .notEqual: "<>"
    case .less: "<"
    case .lessOrEqual: "<="
    case .greater: ">"
    case .greaterOrEqual: ">="
    }
}

/// The body of a computed set's CTE over `relation` (ctx, or what stands in for it)
public func setCteSql(_ set: SetField, relation: String, _ env: SetEnv) -> Result<
    String, ParamError
> {
    let fail = { (message: String) -> Result<String, ParamError> in
        .failure(ParamError("Set \"\(set.base.name.string)\": \(message)"))
    }
    let dimension: (sql: String, dataType: DataType)
    switch env.dimension(set.of) {
    case .failure(let error): return fail(error.message)
    case .success(let value): dimension = value
    }
    let m = quoted(JSString(setMemberColumn))
    let select = "SELECT \(dimension.sql) AS \(m)\nFROM \(relation)\nGROUP BY ALL"

    switch set.definition {
    case .topN(let topN):
        let n: Int
        switch resolveCount(topN.n, env.parameters) {
        case .failure(let error): return fail(error.message)
        case .success(let value): n = value
        }
        let by: String
        switch env.aggregate(topN.by, topN.aggregation) {
        case .failure(let error): return fail(error.message)
        case .success(let value): by = value
        }
        let direction = topN.direction == .top ? "DESC" : "ASC"
        return .success(
            "\(select)\nORDER BY \(by) \(direction) NULLS LAST, \(m) ASC NULLS LAST\nLIMIT \(n)")

    case .condition(.formula(let condition)):
        switch env.formula(condition.formula) {
        case .failure(let error): return fail(error.message)
        case .success(let test): return .success("\(select)\nHAVING COALESCE(\(test), FALSE)")
        }

    case .condition(.compare(let condition)):
        let by: String
        switch env.aggregate(condition.by, condition.aggregation) {
        case .failure(let error): return fail(error.message)
        case .success(let value): by = value
        }
        let value: Double
        switch resolveNumber(condition.value, env.parameters) {
        case .failure(let error): return fail(error.message)
        case .success(let number): value = number
        }
        let literal: String
        do {
            literal = try scalarLiteral(
                .number(value), dataType: value == value.rounded() ? .integer : .float)
        } catch {
            return fail("\(error)")
        }
        return .success("\(select)\nHAVING \(by) \(comparisonSql(condition.op)) \(literal)")

    case .fixed, .combined:
        return fail("only conditions and Top N sets have their own query")
    }
}

/// Combined sets in Swift, for tests and the set dialog's preview
public func combineMembers<T: Hashable>(_ left: [T], _ right: [T], _ op: SetCombination) -> [T] {
    let l = Set(left)
    let r = Set(right)
    switch op {
    case .union: return left + right.filter { !l.contains($0) }
    case .intersect: return left.filter { r.contains($0) }
    case .leftExcept: return left.filter { !r.contains($0) }
    case .rightExcept: return right.filter { !l.contains($0) }
    }
}

/// How a set's boolean shows in headers and legends
public func inOutLabel(_ value: Scalar) -> String {
    switch value {
    case .bool(true): inLabel.string
    case .bool(false): outLabel.string
    default: scalarText(value)
    }
}
