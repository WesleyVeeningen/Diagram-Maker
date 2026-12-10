import DMCalc
import DMCore
import DMSession
import DMSpec
import Foundation

// What the bins, group, set and parameter dialogs are editing (port of the state in
// src/ui/data-pane/BinDialog.tsx, GroupDialog.tsx, SetDialog.tsx and ParameterDialog.tsx). Each is
// a plain value: the dialog binds to it, a test sets its fields and reads `problem` and `command`
// without a window. The data a dialog shows (members, a field's range) lives in the draft too, so
// a snapshot can hand it in.

/// The members of a field, as the group and set dialogs list them
public struct MemberList: Hashable, Sendable {
    public enum Status: Hashable, Sendable {
        case loading, ready
        case failed(String)
    }

    public var status: Status
    public var values: [Scalar]
    /// More members than the list holds: the first ones show
    public var truncated: Bool

    public init(status: Status, values: [Scalar] = [], truncated: Bool = false) {
        self.status = status
        self.values = values
        self.truncated = truncated
    }

    public static let loading = MemberList(status: .loading)

    public static func ready(_ values: [Scalar]) -> MemberList {
        MemberList(status: .ready, values: values)
    }
}

/// How a member reads in a list: Null, numbers and booleans as text
public func memberText(_ value: Scalar) -> String {
    value == .null ? "Null" : scalarText(value)
}

/// What a text box holds as an editable number: empty for none
func numberText(_ value: Double?) -> String {
    value.map { jsString($0) } ?? ""
}

/// `Number(text)` for a dialog box: `nil` when it isn't a finite number, or is blank
func parseNumber(_ text: String) -> Double? {
    let trimmed = text.trimmedName
    guard !trimmed.isEmpty, let value = Double(trimmed), value.isFinite else { return nil }
    return value
}

/// A number typed in, or the parameter that supplies it (bin size, Top N, a condition's value)
public enum NumberEntry: Hashable, Sendable {
    case fixed(String)
    case parameter(Id)

    init(_ value: ParameterOr<Double>?) {
        switch value {
        case .value(let number)?: self = .fixed(numberText(number))
        case .parameter(let reference)?: self = .parameter(reference.parameter)
        case nil: self = .fixed("")
        }
    }

    init(_ value: ParameterOr<Int>) {
        switch value {
        case .value(let number): self = .fixed(String(number))
        case .parameter(let reference): self = .parameter(reference.parameter)
        }
    }
}

/// The parameters a number can come from
func numericParameters(_ parameters: [Parameter]) -> [Parameter] {
    parameters.filter { $0.dataType == .integer || $0.dataType == .float }
}

// MARK: Bins

/// MIN, MAX and the count a suggested bin size is worked out from
public struct FieldRange: Hashable, Sendable {
    public var min: Double
    public var max: Double
    public var count: Int

    public init(min: Double, max: Double, count: Int) {
        self.min = min
        self.max = max
        self.count = count
    }
}

/// Create or edit bins of a numeric field: a name and a size, typed or from a parameter. The
/// size starts at a suggestion from the field's range.
public struct BinDraft: Hashable, Sendable {
    public let dataSource: DataSource
    public let of: Field
    /// The bin field being edited; `nil` while creating
    public let editing: BinField?
    public let parameters: [Parameter]

    public var name: String
    public var fromParameter: Bool
    public var parameterId: Id
    /// What was typed; `nil` until the user types, so the suggestion can fill it in
    public var sizeText: String?
    /// The field's range, once read: `nil` while loading or when it can't be read
    public var range: FieldRange?
    public var rangeStatus: MemberList.Status = .loading

    public init(
        dataSource: DataSource, of: Field, editing: BinField? = nil, parameters: [Parameter]
    ) {
        self.dataSource = dataSource
        self.of = of
        self.editing = editing
        self.parameters = parameters
        name = editing?.base.name.string ?? freeFieldName(dataSource, "\(of.name.string) (bin)")
        switch editing?.size {
        case .parameter(let reference)?:
            fromParameter = true
            parameterId = reference.parameter
        case .value(let size)?:
            fromParameter = false
            parameterId = numericParameters(parameters).first?.id ?? ""
            sizeText = jsString(size)
        case nil:
            fromParameter = false
            parameterId = numericParameters(parameters).first?.id ?? ""
        }
    }

    public var numeric: [Parameter] { numericParameters(parameters) }

    public var title: String {
        editing.map { "Edit \($0.base.name.string)" } ?? "Create Bins of \(of.name.string)"
    }

    public var suggested: Double? {
        range.map { suggestBinSize(min: $0.min, max: $0.max, count: $0.count) }
    }

    /// The size box: what was typed, or else the suggestion
    public var shownSize: String {
        sizeText ?? suggested.map { jsString($0) } ?? ""
    }

    public var problem: String? {
        if name.trimmedName.isEmpty { return "Give the bins a name" }
        if fromParameter && parameterId.isEmpty { return "Pick a parameter" }
        if !fromParameter, !(parseNumber(shownSize).map { $0 > 0 } ?? false) {
            return "The size must be a number above 0"
        }
        if let clash = fieldNameError(dataSource, name, exceptId: editing?.base.id) {
            return clash
        }
        return nil
    }

    /// The bin field Save writes, or `nil` while there is a problem
    public var field: Field? {
        guard problem == nil else { return nil }
        let size: ParameterOr<Double> =
            fromParameter
            ? .parameter(ParameterRef(parameter: parameterId)) : .value(parseNumber(shownSize) ?? 1)
        var made = newBinField(of: of, size: size, name: name)
        if let editing { made.base.id = editing.base.id }
        return made
    }

    public var command: Command? {
        guard let field else { return nil }
        return editing == nil
            ? addFieldCommand(dataSourceId: dataSource.id, field: field)
            : replaceFieldCommand(dataSourceId: dataSource.id, field: field)
    }
}

// MARK: Groups

/// Create or edit a group: tick members, name the group, repeat. Members left over keep their
/// own name, or go to "Other". A member is in one group at most (`assignMembers`).
public struct GroupDraft: Hashable, Sendable {
    public let dataSource: DataSource
    public let of: Field
    public let editing: GroupField?

    public var name: String
    public var groups: [FieldGroup]
    public var includeOther: Bool
    /// The ticked members, waiting for Group
    public var picked: [Scalar] = []
    /// The label the next Group gives; blank joins the members' names
    public var label = ""
    public var members: MemberList = .loading

    public init(dataSource: DataSource, of: Field, editing: GroupField? = nil) {
        self.dataSource = dataSource
        self.of = of
        self.editing = editing
        name = editing?.base.name.string ?? freeFieldName(dataSource, "\(of.name.string) (group)")
        groups = editing?.groups ?? []
        includeOther = editing?.includeOther ?? false
    }

    public var title: String {
        editing.map { "Edit \($0.base.name.string)" } ?? "Create Group of \(of.name.string)"
    }

    public func isPicked(_ value: Scalar) -> Bool { picked.contains(value) }

    public mutating func toggle(_ value: Scalar) {
        if let index = picked.firstIndex(of: value) {
            picked.remove(at: index)
        } else {
            picked.append(value)
        }
    }

    /// The group a member is in, for the tag beside it
    public func groupLabel(of value: Scalar) -> String? {
        groups.first { $0.members.contains(value) }?.label.string
    }

    /// Group: the ticked members join a group named by the label (or their own names)
    public mutating func groupPicked() {
        let chosen = members.values.filter { picked.contains($0) }
        let typed = label.trimmedName
        let text = typed.isEmpty ? chosen.map(memberText).joined(separator: ", ") : typed
        guard !chosen.isEmpty, !text.isEmpty else { return }
        groups = assignMembers(groups, label: JSString(text), members: chosen)
        picked = []
        label = ""
    }

    public mutating func ungroup(_ label: JSString) {
        groups.removeAll { $0.label == label }
    }

    public var problem: String? {
        if name.trimmedName.isEmpty { return "Give the group field a name" }
        if groups.isEmpty { return "Pick members and group them first" }
        return fieldNameError(dataSource, name, exceptId: editing?.base.id)
    }

    public var field: Field? {
        guard problem == nil else { return nil }
        var made = newGroupField(of: of, groups: groups, includeOther: includeOther, name: name)
        if let editing { made.base.id = editing.base.id }
        return made
    }

    public var command: Command? {
        guard let field else { return nil }
        return editing == nil
            ? addFieldCommand(dataSourceId: dataSource.id, field: field)
            : replaceFieldCommand(dataSourceId: dataSource.id, field: field)
    }
}

// MARK: Sets

/// Create or edit a set: hand-picked members, a condition on an aggregate, or the top / bottom N
/// by an aggregate (N typed or from a parameter). Combining two sets on the same field is its own
/// mode, opened from a set's menu.
public struct SetDraft: Hashable, Sendable {
    public enum Mode: String, Hashable, Sendable, CaseIterable {
        case fixed, condition, topN, combined

        public var label: String {
            switch self {
            case .fixed: "Members"
            case .condition: "Condition"
            case .topN: "Top"
            case .combined: "Combined"
            }
        }

        /// The tabs; Combined opens on its own
        public static let tabs: [Mode] = [.fixed, .condition, .topN]
    }

    public static let aggregations: [Aggregation] = [
        .sum, .avg, .min, .max, .count, .countd, .median,
    ]
    public static let comparisons: [Comparison] = [
        .greater, .greaterOrEqual, .less, .lessOrEqual, .equal, .notEqual,
    ]

    public let dataSource: DataSource
    public let of: Field
    public let editing: SetField?
    public let parameters: [Parameter]

    public var mode: Mode
    public var name: String
    public var picked: [Scalar]
    public var members: MemberList = .loading
    /// Condition and Top N share the aggregate they test or rank by
    public var by: Id
    public var aggregation: Aggregation
    public var op: Comparison
    public var threshold: NumberEntry
    public var direction: TopDirection
    public var n: NumberEntry
    public var leftId: Id
    public var rightId: Id
    public var combineOp: SetCombination

    /// `combineWith`: open in Combined mode with this set on the left
    public init(
        dataSource: DataSource, of: Field, editing: SetField? = nil,
        combineWith: SetField? = nil, parameters: [Parameter]
    ) {
        self.dataSource = dataSource
        self.of = of
        self.editing = editing
        self.parameters = parameters
        let definition = editing?.definition
        let defaultName =
            combineWith.map { "\($0.base.name.string) combined" } ?? "\(of.name.string) set"
        name = editing?.base.name.string ?? freeFieldName(dataSource, defaultName)
        let firstMeasure =
            dataSource.fields.first { $0.role == .measure && $0.base.hidden != true }?.id ?? ""

        mode = .fixed
        picked = []
        by = firstMeasure
        aggregation = .sum
        op = .greater
        threshold = .fixed("")
        direction = .top
        n = .fixed("10")
        leftId = combineWith?.base.id ?? editing?.base.id ?? ""
        rightId = ""
        combineOp = .union
        switch definition {
        case .fixed(let members)?:
            picked = members
        case .condition(.compare(let compare))?:
            mode = .condition
            by = compare.by
            aggregation = compare.aggregation
            op = compare.op
            threshold = NumberEntry(compare.value)
        case .condition(.formula)?:
            mode = .condition
        case .topN(let top)?:
            mode = .topN
            by = top.by
            aggregation = top.aggregation
            direction = top.direction
            n = NumberEntry(top.n)
        case .combined(let combined)?:
            mode = .combined
            leftId = combined.left
            rightId = combined.right
            combineOp = combined.op
        case nil:
            break
        }
        if combineWith != nil { mode = .combined }
        if mode == .combined && rightId.isEmpty {
            let left = leftId
            rightId = setsOnField.first { $0.base.id != left }?.base.id ?? ""
        }
    }

    public var numeric: [Parameter] { numericParameters(parameters) }

    public var measures: [Field] {
        dataSource.fields.filter { $0.role == .measure && $0.base.hidden != true }
    }

    /// The other sets on the same field, for Combined
    public var setsOnField: [SetField] {
        dataSource.fields.compactMap { field in
            guard case .set(let set) = field, set.of == of.id, set.base.id != editing?.base.id
            else { return nil }
            return set
        }
    }

    public var title: String {
        editing.map { "Edit \($0.base.name.string)" } ?? "Create Set of \(of.name.string)"
    }

    public func isPicked(_ value: Scalar) -> Bool { picked.contains(value) }

    public mutating func toggle(_ value: Scalar) {
        if let index = picked.firstIndex(of: value) {
            picked.remove(at: index)
        } else {
            picked.append(value)
        }
    }

    /// The definition Save writes, or what is wrong with it
    public var definition: Result<SetDefinition, ParamError> {
        switch mode {
        case .fixed:
            return .success(.fixed(members: picked))
        case .condition:
            if by.isEmpty { return .failure(ParamError("Pick a field for the condition")) }
            let value: ParameterOr<Double>
            switch threshold {
            case .parameter(let id): value = .parameter(ParameterRef(parameter: id))
            case .fixed(let text):
                guard let number = parseNumber(text) else {
                    return .failure(ParamError("Type the value to compare with"))
                }
                value = .value(number)
            }
            return .success(
                .condition(
                    .compare(
                        CompareCondition(by: by, aggregation: aggregation, op: op, value: value))))
        case .topN:
            if by.isEmpty { return .failure(ParamError("Pick a field to rank by")) }
            let count: ParameterOr<Int>
            switch n {
            case .parameter(let id): count = .parameter(ParameterRef(parameter: id))
            case .fixed(let text):
                guard let number = parseNumber(text), number >= 1, number == number.rounded(),
                    number <= Double(Int32.max)
                else { return .failure(ParamError("N must be a whole number of 1 or more")) }
                count = .value(Int(number))
            }
            return .success(
                .topN(TopN(direction: direction, n: count, by: by, aggregation: aggregation)))
        case .combined:
            if leftId.isEmpty || rightId.isEmpty { return .failure(ParamError("Pick two sets")) }
            if leftId == rightId { return .failure(ParamError("Pick two different sets")) }
            return .success(.combined(CombinedSet(left: leftId, right: rightId, op: combineOp)))
        }
    }

    public var problem: String? {
        if name.trimmedName.isEmpty { return "Give the set a name" }
        if case .failure(let error) = definition { return error.message }
        return fieldNameError(dataSource, name, exceptId: editing?.base.id)
    }

    public var field: Field? {
        guard problem == nil, case .success(let definition) = definition else { return nil }
        var made = newSetField(of: of, definition: definition, name: name)
        if let editing { made.base.id = editing.base.id }
        return made
    }

    public var command: Command? {
        guard let field else { return nil }
        return editing == nil
            ? addFieldCommand(dataSourceId: dataSource.id, field: field)
            : replaceFieldCommand(dataSourceId: dataSource.id, field: field)
    }
}

extension SetCombination {
    public var label: String {
        switch self {
        case .union: "All members in both sets"
        case .intersect: "Shared members only"
        case .leftExcept: "Left minus shared"
        case .rightExcept: "Right minus shared"
        }
    }
}

// MARK: Parameters

/// Create or edit a parameter: name, data type, allowed values (all, a list, a range) and the
/// current value. List lines read "value" or "value = Display name".
public struct ParameterDraft: Hashable, Sendable {
    public enum AllowedKind: String, Hashable, Sendable, CaseIterable {
        case all, list, range

        public var label: String {
            switch self {
            case .all: "All"
            case .list: "List"
            case .range: "Range"
            }
        }
    }

    public static let dataTypes: [(DataType, String)] = [
        (.integer, "Whole number"), (.float, "Decimal number"), (.string, "Text"),
        (.boolean, "True / false"), (.date, "Date"), (.datetime, "Date and time"),
    ]

    public let parameters: [Parameter]
    public let editing: Parameter?

    public var name: String
    public var dataType: DataType
    public var kind: AllowedKind
    public var valueText: String
    public var minText: String
    public var maxText: String
    public var stepText: String
    public var listLines: String

    public init(parameters: [Parameter], editing: Parameter? = nil) {
        self.parameters = parameters
        self.editing = editing
        name = editing?.name.string ?? freeParameterName(parameters)
        dataType = editing?.dataType ?? .integer
        valueText = Self.text(editing?.value ?? .number(10))
        listLines = ""
        switch editing?.allowed {
        case .all?:
            kind = .all
            (minText, maxText, stepText) = ("1", "20", "1")
        case .list(let values)?:
            kind = .list
            (minText, maxText, stepText) = ("1", "20", "1")
            listLines = values.map { entry in
                let value = Self.text(entry.value)
                return entry.alias.map { "\(value) = \($0.string)" } ?? value
            }.joined(separator: "\n")
        case .range(let min, let max, let step)?:
            kind = .range
            minText = Self.text(min)
            maxText = Self.text(max)
            stepText = numberText(step)
        case nil:
            kind = .range
            (minText, maxText, stepText) = ("1", "20", "1")
        }
    }

    static func text(_ value: Scalar) -> String { value == .null ? "" : scalarText(value) }

    static func text(_ bound: NumberOrText?) -> String {
        switch bound {
        case .number(let number)?: jsString(number)
        case .text(let text)?: text.string
        case nil: ""
        }
    }

    public var title: String {
        editing.map { "Edit \($0.name.string)" } ?? "Create Parameter"
    }

    public var isNumeric: Bool { dataType == .integer || dataType == .float }

    public var rangeAllowed: Bool { isNumeric || dataType == .date || dataType == .datetime }

    /// Range is greyed out for text and booleans, and reads as All
    public var shownKind: AllowedKind { kind == .range && !rangeAllowed ? .all : kind }

    /// Everything typed as a parameter, or the first thing wrong with it
    public var built: Result<Parameter, ParamError> {
        if let problem = parameterNameError(parameters, name, exceptId: editing?.id) {
            return .failure(ParamError(problem))
        }
        var draft = Parameter(
            id: editing?.id ?? nextId("param", taken: parameters.map(\.id)),
            name: JSString(name.trimmedName), dataType: dataType, value: .null, allowed: .all)
        let type = dataType
        // Text as the parameter's type. Text parameters keep what was typed, trimmed.
        func parse(_ input: String, _ what: String) -> Result<Scalar, ParamError> {
            parseParameterInput(draft, type == .string ? input.trimmedName : input)
                .mapError { ParamError("\(what): \($0.message)") }
        }

        switch shownKind {
        case .list:
            var values: [ParameterListValue] = []
            for line in listLines.split(separator: "\n", omittingEmptySubsequences: false) {
                if String(line).trimmedName.isEmpty { continue }
                let parts = line.split(
                    separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                let raw = String(parts[0])
                switch parse(raw, "“\(raw.trimmedName)”") {
                case .failure(let error): return .failure(error)
                case .success(let value):
                    let alias = parts.count > 1 ? String(parts[1]).trimmedName : ""
                    values.append(
                        ParameterListValue(
                            value: value, alias: alias.isEmpty ? nil : JSString(alias)))
                }
            }
            if values.isEmpty {
                return .failure(ParamError("Add at least one value, one per line"))
            }
            draft.allowed = .list(values: values)
        case .range:
            var bounds: [NumberOrText?] = [nil, nil]
            for (index, (input, what)) in [(minText, "Minimum"), (maxText, "Maximum")].enumerated()
            where !input.trimmedName.isEmpty {
                switch parseParameterInput(draft, input) {
                case .failure(let error): return .failure(ParamError("\(what): \(error.message)"))
                case .success(.number(let number)): bounds[index] = .number(number)
                case .success(.string(let text)): bounds[index] = .text(text)
                case .success: break
                }
            }
            var step: Double?
            if isNumeric && !stepText.trimmedName.isEmpty {
                var probe = draft
                probe.dataType = .float
                switch parseParameterInput(probe, stepText) {
                case .failure(let error): return .failure(ParamError("Step: \(error.message)"))
                case .success(.number(let number)): step = number
                case .success: break
                }
                if let step, !(step > 0) { return .failure(ParamError("The step must be above 0")) }
            }
            let inverted: Bool =
                switch (bounds[0], bounds[1]) {
                case (.number(let low)?, .number(let high)?): low > high
                case (.text(let low)?, .text(let high)?): utf16Less(high, low)
                default: false
                }
            if inverted { return .failure(ParamError("The minimum is above the maximum")) }
            draft.allowed = .range(min: bounds[0], max: bounds[1], step: step)
        case .all:
            break
        }

        var value: Scalar
        if case .list(let values) = draft.allowed, valueText.trimmedName.isEmpty {
            value = values[0].value
        } else {
            switch parse(valueText, "Current value") {
            case .failure(let error): return .failure(error)
            case .success(let parsed): value = parsed
            }
        }
        switch allowedValue(draft, value) {
        case .success(let allowed): value = allowed
        case .failure(let error):
            guard case .list(let values) = draft.allowed else {
                return .failure(ParamError("Current value: \(error.message)"))
            }
            value = values[0].value
        }
        draft.value = value
        return .success(draft)
    }

    public var problem: String? {
        if case .failure(let error) = built { return error.message }
        return nil
    }

    public var command: Command? {
        guard case .success(let parameter) = built else { return nil }
        if editing != nil { return replaceParameterCommand(parameter) }
        return addParameterCommand(
            NewParameter(
                name: parameter.name, dataType: parameter.dataType, value: parameter.value,
                allowed: parameter.allowed))
    }
}
