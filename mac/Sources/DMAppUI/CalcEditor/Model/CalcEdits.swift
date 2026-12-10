import DMCalc
import DMCore
import DMSpec
import Foundation

// The edits behind the calc editor and the data pane's Rename and Delete (port of
// src/ui/calc-editor/commands.ts, plus what the web leaves to later). Each is a pure function from
// workbook to workbook, so the host runs it as one undo step, and each keeps the workbook whole:
// - a rename rewrites every formula that names the calc, since formulas refer to fields by name
// - an edit re-checks the calcs that depend on the changed one and updates their type and role
// - a delete takes the calc off every sheet, and refuses while another field still needs it

/// What the editor saves
nonisolated public struct CalcDraft: Hashable, Sendable {
    public var name: String
    public var formula: String
    public var shape: FieldShape

    public init(name: String, formula: String, shape: FieldShape) {
        self.name = name
        self.formula = formula
        self.shape = shape
    }
}

/// A calc that uses the one being changed, after the change
nonisolated public struct DependentCheck: Hashable, Sendable {
    public var id: Id
    public var name: String
    /// The first error the dependent has after the change; nil while it still works
    public var problem: String?
    /// Its type or role changed with it
    public var reshaped: Bool
}

nonisolated public enum CalcEdits {
    // MARK: Labels, for the Edit menu: "Undo Create Profit Ratio"

    public static func createLabel(_ name: String) -> String { "Create \(name)" }
    public static func editLabel(_ name: String) -> String { "Edit \(name)" }
    public static func renameLabel(_ name: String) -> String { "Rename \(name)" }
    public static func deleteLabel(_ name: String) -> String { "Delete \(name)" }

    // MARK: Edits

    public static func create(_ workbook: Workbook, _ dataSourceId: Id, _ draft: CalcDraft) throws
        -> Workbook
    {
        let shape = draft.shape
        return try addCalculatedField(
            workbook, dataSourceId,
            NewCalculatedField(
                name: JSString(trimmed(draft.name)), formula: JSString(draft.formula),
                dataType: shape.dataType, role: shape.role, kind: shape.kind,
                defaultAggregation: shape.defaultAggregation))
    }

    /// A new formula, shape and maybe name for a calc. Formulas that named it follow the rename,
    /// and its dependents are re-checked.
    public static func edit(
        _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ draft: CalcDraft
    ) throws -> Workbook {
        try editReport(workbook, dataSourceId, fieldId, draft).workbook
    }

    /// `edit`, and what happened to the calcs that depend on this one
    public static func editReport(
        _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ draft: CalcDraft
    ) throws -> (workbook: Workbook, dependents: [DependentCheck]) {
        let name = JSString(trimmed(draft.name))
        var after = try renameReferences(workbook, dataSourceId, fieldId, to: name)
        let shape = draft.shape
        after = try updateCalculatedField(
            after, dataSourceId, fieldId,
            CalculatedFieldChanges(
                name: name, formula: JSString(draft.formula), dataType: shape.dataType,
                role: shape.role, kind: shape.kind, defaultAggregation: shape.defaultAggregation))
        return try recheckDependents(after, dataSourceId, of: fieldId)
    }

    /// Any field's new name; formulas that named it are rewritten to the new one
    public static func rename(
        _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, _ name: String
    ) throws -> Workbook {
        let dataSource = try dataSource(workbook, dataSourceId)
        if let problem = nameProblem(name, dataSource, fieldId: fieldId) {
            throw SpecError(problem)
        }
        let newName = JSString(trimmed(name))
        let after = try renameReferences(workbook, dataSourceId, fieldId, to: newName)
        return try renameField(after, dataSourceId, fieldId, newName)
    }

    /// Removes a calc and every pill and filter on it. Refused while another field, a sort or
    /// anything else the validator checks still needs it, so the workbook never points at nothing.
    public static func delete(_ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id) throws
        -> Workbook
    {
        let dataSource = try dataSource(workbook, dataSourceId)
        guard let field = findField(dataSource, fieldId), case .calc = field else {
            throw SpecError("“\(fieldId.string)” is not a calculation.")
        }
        let users = directUsers(of: fieldId, in: dataSource, workbook.parameters)
        if let user = users.first {
            throw SpecError(
                "“\(user.name.string)” uses “\(field.name.string)”. Change or delete it first.")
        }

        var after = workbook
        for sheet in workbook.sheets where sheet.dataSourceId == dataSourceId {
            for located in sheetPills(sheet) where located.pill.field == fieldId {
                after = try removePill(after, sheet.id, located.pill.id)
            }
            for filter in sheet.filters where filter.field == fieldId {
                after = try removeFilter(after, sheet.id, filter.id)
            }
        }
        for filter in dataSource.dataSourceFilters where filter.field == fieldId {
            after = try removeDataSourceFilter(after, dataSourceId, filter.id)
        }
        guard let index = after.dataSources.firstIndex(where: { $0.id == dataSourceId }) else {
            throw SpecError("Unknown data source “\(dataSourceId.string)”.")
        }
        after.dataSources[index].fields.removeAll { $0.id == fieldId }
        after.dataSources[index].extractFilters.removeAll { $0.field == fieldId }

        // Anything else that still points at the field shows up as a new validation error
        let before = Set(validate(workbook).filter { $0.severity == .error }.map(\.message))
        if let left = validate(after).first(where: {
            $0.severity == .error && !before.contains($0.message)
        }) {
            throw SpecError("“\(field.name.string)” is still in use: \(left.message)")
        }
        return after
    }

    // MARK: Dependents

    /// Every calc that reads `fieldId`, directly or through other calcs, in data source order
    public static func dependents(
        of fieldId: Id, in dataSource: DataSource, _ parameters: [Parameter]
    ) -> [Field] {
        var readers: [Id: [Id]] = [:]
        for field in dataSource.fields {
            guard case .calc(let calc) = field else { continue }
            for ref in references(calc, dataSource, parameters) {
                readers[ref, default: []].append(field.id)
            }
        }
        var found = Set<Id>()
        var queue = [fieldId]
        while let next = queue.popLast() {
            for reader in readers[next] ?? [] where reader != fieldId {
                if found.insert(reader).inserted { queue.append(reader) }
            }
        }
        return dataSource.fields.filter { found.contains($0.id) }
    }

    /// Checks every calc that depends on `fieldId` again, in the edited workbook. A dependent
    /// that still works takes its new type, and its new role when its level class changed; one
    /// that broke is kept as written and reported.
    public static func recheckDependents(
        _ workbook: Workbook, _ dataSourceId: Id, of fieldId: Id
    ) throws -> (workbook: Workbook, dependents: [DependentCheck]) {
        let dataSource = try dataSource(workbook, dataSourceId)
        var after = workbook
        var report: [DependentCheck] = []
        for field in dependents(of: fieldId, in: dataSource, workbook.parameters) {
            guard case .calc(let calc) = field else { continue }
            let analysis = analyzeFormula(
                calc.formula.string,
                AnalyzeEnv(
                    dataSource: dataSource, parameters: workbook.parameters, fieldId: field.id))
            guard let shape = analysis.shape else {
                let problem = analysis.errors.first?.message ?? "The calculation has a problem."
                report.append(
                    DependentCheck(
                        id: field.id, name: field.name.string, problem: problem, reshaped: false))
                continue
            }
            let reshape = needsReshape(field.base, to: shape, level: analysis.level ?? .row)
            if reshape {
                after = try updateCalculatedField(
                    after, dataSourceId, field.id,
                    CalculatedFieldChanges(
                        dataType: shape.dataType, role: shape.role, kind: shape.kind,
                        defaultAggregation: shape.defaultAggregation))
            }
            report.append(
                DependentCheck(
                    id: field.id, name: field.name.string, problem: nil, reshaped: reshape))
        }
        return (after, report)
    }

    /// A user's own choice of role or aggregation survives as long as the calc still returns the
    /// same type at the same kind of level
    private static func needsReshape(_ base: FieldBase, to shape: FieldShape, level: Level) -> Bool
    {
        let wasAggregate = base.defaultAggregation == .agg
        return base.dataType != shape.dataType || wasAggregate != (level == .aggregate)
    }

    // MARK: References by name

    /// The fields a formula reads directly; a formula that doesn't check still names some
    private static func references(
        _ calc: CalcField, _ dataSource: DataSource, _ parameters: [Parameter]
    ) -> [Id] {
        guard let ast = parse(calc.formula).ast else { return [] }
        var ids: [Id] = []
        visitFieldNodes(ast) { name, qualifier, _ in
            if let id = resolve(name, qualifier, in: dataSource) { ids.append(id) }
        }
        return ids
    }

    /// Fields that can't exist without `fieldId`: calcs and set formulas that name it, and groups,
    /// bins and sets built on it
    private static func directUsers(
        of fieldId: Id, in dataSource: DataSource, _ parameters: [Parameter]
    ) -> [Field] {
        dataSource.fields.filter { field in
            guard field.id != fieldId else { return false }
            if field.of == fieldId { return true }
            return formulas(of: field).contains { formula in
                guard let ast = parse(formula).ast else { return false }
                var uses = false
                visitFieldNodes(ast) { name, qualifier, _ in
                    if resolve(name, qualifier, in: dataSource) == fieldId { uses = true }
                }
                return uses
            }
        }
    }

    private static func formulas(of field: Field) -> [JSString] {
        switch field {
        case .calc(let calc): [calc.formula]
        case .set(let set):
            if case .condition(.formula(let condition)) = set.definition {
                [condition.formula]
            } else {
                []
            }
        default: []
        }
    }

    /// The field a name in a formula means, the way the checker finds it: exact name first, then
    /// any case, and only in this data source
    private static func resolve(_ name: JSString, _ qualifier: JSString?, in dataSource: DataSource)
        -> Id?
    {
        if let qualifier, qualifier.string.lowercased() != dataSource.name.string.lowercased() {
            return nil
        }
        if let exact = dataSource.fields.first(where: { $0.name == name }) { return exact.id }
        let lower = name.string.lowercased()
        return dataSource.fields.first { $0.name.string.lowercased() == lower }?.id
    }

    private static func visitFieldNodes(
        _ expr: Expr, _ visit: (JSString, JSString?, Span) -> Void
    ) {
        var stack = [expr]
        while let node = stack.popLast() {
            if case .field(let name, let qualifier) = node.kind {
                visit(name, qualifier, node.span)
            }
            stack.append(contentsOf: node.children)
        }
    }

    /// Every formula on the data source (calcs, set conditions, data source and sheet filters)
    /// with the references to `fieldId` spelled `[newName]`
    private static func renameReferences(
        _ workbook: Workbook, _ dataSourceId: Id, _ fieldId: Id, to newName: JSString
    ) throws -> Workbook {
        let dataSource = try dataSource(workbook, dataSourceId)
        guard let field = findField(dataSource, fieldId) else {
            throw SpecError("Unknown field “\(fieldId.string)”.")
        }
        if field.name == newName { return workbook }
        let rewrite = { (formula: JSString) in
            rewritten(formula, naming: fieldId, in: dataSource, as: newName)
        }

        var after = workbook
        guard let index = after.dataSources.firstIndex(where: { $0.id == dataSourceId }) else {
            return workbook
        }
        var source = after.dataSources[index]
        source.fields = source.fields.map { field in
            switch field {
            case .calc(var calc):
                calc.formula = rewrite(calc.formula)
                return .calc(calc)
            case .set(var set):
                if case .condition(.formula(var condition)) = set.definition {
                    condition.formula = rewrite(condition.formula)
                    set.definition = .condition(.formula(condition))
                }
                return .set(set)
            default:
                return field
            }
        }
        source.extractFilters = source.extractFilters.map { rewriteFilter($0, rewrite) }
        source.dataSourceFilters = source.dataSourceFilters.map { rewriteFilter($0, rewrite) }
        after.dataSources[index] = source

        for sheetIndex in after.sheets.indices
        where after.sheets[sheetIndex].dataSourceId == dataSourceId {
            after.sheets[sheetIndex].filters = after.sheets[sheetIndex].filters.map { filter in
                guard case .formula(var condition) = filter.condition else { return filter }
                var copy = filter
                condition.formula = rewrite(condition.formula)
                copy.condition = .formula(condition)
                return copy
            }
        }
        return after
    }

    private static func rewriteFilter(_ filter: SourceFilter, _ rewrite: (JSString) -> JSString)
        -> SourceFilter
    {
        guard case .formula(var condition) = filter.condition else { return filter }
        var copy = filter
        condition.formula = rewrite(condition.formula)
        copy.condition = .formula(condition)
        return copy
    }

    /// One formula with each reference to `fieldId` replaced by `[newName]`. Only the name token
    /// changes, so a qualifier, spacing and comments stay as written. A formula that doesn't parse
    /// is left alone.
    static func rewritten(
        _ formula: JSString, naming fieldId: Id, in dataSource: DataSource, as newName: JSString
    ) -> JSString {
        guard let ast = parse(formula).ast, let tokens = try? tokenize(formula) else {
            return formula
        }
        var spans: [Span] = []
        visitFieldNodes(ast) { name, qualifier, span in
            if resolve(name, qualifier, in: dataSource) == fieldId { spans.append(span) }
        }
        // The name is the last token of the reference: `[Sales]`, `Sales` or `[Orders].[Sales]`
        let ranges = spans.compactMap { span in
            tokens.last { $0.to == span.to && ($0.type == .field || $0.type == .identifier) }
        }.map { $0.from..<$0.to }
        guard !ranges.isEmpty else { return formula }

        var units = formula.units
        let replacement = Array(bracketed(newName.string).utf16)
        for range in Set(ranges).sorted(by: { $0.lowerBound > $1.lowerBound }) {
            units.replaceSubrange(range, with: replacement)
        }
        return JSString(units: units)
    }

    // MARK: Helpers

    private static func dataSource(_ workbook: Workbook, _ id: Id) throws -> DataSource {
        guard let dataSource = findDataSource(workbook, id) else {
            throw SpecError("Unknown data source “\(id.string)”.")
        }
        return dataSource
    }

    private static func trimmed(_ name: String) -> String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
