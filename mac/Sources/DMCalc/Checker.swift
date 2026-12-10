import DMCore
import DMSpec

// Type and level checker (port of src/calc/checker.ts). Every AST node gets a data type and an
// aggregation level (docs/recon/calculations.md §2.1, docs/architecture.md §7.1), and mixing
// errors are reported with the span of the part that is wrong.

/// - constant: literals, parameters and functions of only constants
/// - row: per source row (fields, row functions, FIXED results)
/// - aggregate: one value per mark (SUM, AVG, ...)
/// - viewLod: INCLUDE / EXCLUDE results, row-shaped but tied to the view's dimensions
/// - tableCalc: computed on the marks after the query; mixes like an aggregate
public enum Level: String, Hashable, Sendable {
    case constant, row, aggregate, viewLod, tableCalc

    /// Higher wins when levels combine
    fileprivate var rank: Int {
        switch self {
        case .constant: 0
        case .row: 1
        case .viewLod: 2
        case .aggregate: 3
        case .tableCalc: 4
        }
    }

    fileprivate var isRowLike: Bool { self == .row || self == .viewLod }
    fileprivate var isAggregateLike: Bool { self == .aggregate || self == .tableCalc }
}

/// `null` is the type of NULL itself. `unknown` only shows up next to an error.
public enum CalcType: String, Hashable, Sendable {
    case string, integer, float, boolean, date, datetime, null, unknown

    init(_ type: DataType) {
        self = CalcType(rawValue: type.rawValue)!
    }

    fileprivate var isNumeric: Bool { self == .integer || self == .float }
    fileprivate var isDateLike: Bool { self == .date || self == .datetime }
}

public struct NodeInfo: Hashable, Sendable {
    public var dataType: CalcType
    public var level: Level

    public init(dataType: CalcType, level: Level) {
        self.dataType = dataType
        self.level = level
    }
}

public struct CheckEnv: Sendable {
    /// Fields of the calc's data source. Calculated fields are checked recursively.
    public var fields: [Field]
    public var parameters: [Parameter]
    /// When set, `[Name].[Field]` must use this data source name as qualifier
    public var dataSourceName: JSString?
    /// The calculated field being edited, so a formula that refers to itself is caught
    public var fieldId: Id?

    public init(
        fields: [Field], parameters: [Parameter], dataSourceName: JSString? = nil,
        fieldId: Id? = nil
    ) {
        self.fields = fields
        self.parameters = parameters
        self.dataSourceName = dataSourceName
        self.fieldId = fieldId
    }
}

public struct Checked: Sendable {
    public var ast: Expr
    public var dataType: CalcType
    public var level: Level
    /// Fields the formula reads directly, in order of first use
    public var refs: [FieldId]
    /// Parameters the formula reads, in order of first use
    public var parameters: [Id]
    public var diagnostics: [CalcDiagnostic]
    /// Type and level of every node by `Expr.id`, for the SQL compiler and editor hovers
    public var info: [Int: NodeInfo]
}

/// What `checkFormula` gives back: a `Checked` that has no tree when the text doesn't parse
public struct FormulaCheck: Sendable {
    public var ast: Expr?
    public var dataType: CalcType
    public var level: Level
    public var refs: [FieldId]
    public var parameters: [Id]
    public var diagnostics: [CalcDiagnostic]
    public var info: [Int: NodeInfo]
}

/// The common type of two values, or nil when they don't go together. NULL fits anything,
/// integer widens to float and date to datetime.
public func unifyTypes(_ a: CalcType, _ b: CalcType) -> CalcType? {
    if a == .unknown || b == .unknown { return .unknown }
    if a == b { return a }
    if a == .null { return b }
    if b == .null { return a }
    if a.isNumeric && b.isNumeric { return .float }
    if a.isDateLike && b.isDateLike { return .datetime }
    return nil
}

/// Result type of an arithmetic operator, or nil when it can't be applied
private func arithmeticType(_ op: BinaryOp, _ left: CalcType, _ right: CalcType) -> CalcType? {
    if left == .null && right == .null { return .null }
    // A NULL operand takes the type of the other side
    let l = left == .null ? right : left
    let r = right == .null ? left : right

    if l.isNumeric && r.isNumeric {
        if op == .divide || op == .power { return .float }
        return l == .integer && r == .integer ? .integer : .float
    }
    if op == .add {
        if l == .string && r == .string { return .string }
        if l.isDateLike && r.isNumeric { return l }
        if l.isNumeric && r.isDateLike { return r }
    }
    if op == .subtract {
        if l.isDateLike && r.isNumeric { return l }
        // Days between two dates. Whole days for dates, fractional with times.
        if l.isDateLike && r.isDateLike { return l == .date && r == .date ? .integer : .float }
    }
    return nil
}

/// "2 arguments", "1 or 2 arguments", "1 to 3 arguments"
private func describeCounts(_ counts: [Int]) -> String {
    let sorted = Array(Set(counts)).sorted()
    let last = sorted[sorted.count - 1]
    let noun = last == 1 ? "argument" : "arguments"
    if sorted.count == 1 { return last == 0 ? "no arguments" : "\(last) \(noun)" }
    let isRange = sorted.indices.allSatisfy { $0 == 0 || sorted[$0] == sorted[$0 - 1] + 1 }
    if isRange && sorted.count > 2 { return "\(sorted[0]) to \(last) \(noun)" }
    let head = sorted.dropLast().map(String.init).joined(separator: ", ")
    return "\(head) or \(last) \(noun)"
}

private let typeNames: [ParamType: String] = [
    .number: "a number", .string: "a string", .boolean: "a boolean", .date: "a date",
]

/// How many calculated fields may be checked inside one another. The web has no limit and runs
/// out of stack on a chain of thousands; a workbook is input, so here it is an error.
private let maxCalcNesting = 64

/// Checks a parsed formula
public func check(_ ast: Expr, _ env: CheckEnv) -> Checked {
    // A calculated field's own formula can be as deep as any, so a checker that may read one
    // gets the large stack too
    if ast.depth <= 8 && !env.hasCalcFields { return runCheck(ast, env) }
    return onLargeStack { runCheck(ast, env) }
}

private func runCheck(_ ast: Expr, _ env: CheckEnv) -> Checked {
    let cache = CheckCache(env)
    if let fieldId = env.fieldId { cache.states[fieldId] = .checking }
    return Checker(env: env, cache: cache).run(ast)
}

extension CheckEnv {
    fileprivate var hasCalcFields: Bool {
        fields.contains {
            if case .calc = $0 { true } else { false }
        }
    }
}

/// Parse and check in one go, which is what the calc editor needs on every keystroke
public func checkFormula(_ source: JSString, _ env: CheckEnv) -> FormulaCheck {
    if source.units.count <= smallFormulaUnits && !env.hasCalcFields {
        return checkParsed(source, env)
    }
    return onLargeStack { checkParsed(source, env) }
}

private func checkParsed(_ source: JSString, _ env: CheckEnv) -> FormulaCheck {
    let parsed = parse(units: source.units)
    guard let ast = parsed.ast else {
        return FormulaCheck(
            ast: nil, dataType: .unknown, level: .constant, refs: [], parameters: [],
            diagnostics: parsed.diagnostics, info: [:])
    }
    let checked = runCheck(ast, env)
    return FormulaCheck(
        ast: ast, dataType: checked.dataType, level: checked.level, refs: checked.refs,
        parameters: checked.parameters, diagnostics: checked.diagnostics, info: checked.info)
}

public func checkFormula(_ source: String, _ env: CheckEnv) -> FormulaCheck {
    checkFormula(JSString(source), env)
}

/// Checking state of a calculated field referenced by the formula
private enum FieldState {
    case done(NodeInfo)
    case checking, error, cycle
}

/// Names to things, exact and then lower case, each built on first use. When two things have
/// the same name the first one wins, as it does in the web's `find`.
private struct NameIndex<Item> {
    private var exact: [JSString: Item] = [:]
    private var lower: [JSString: Item] = [:]
    private var items: [(name: JSString, item: Item)]
    private var built = false

    init(_ items: [(name: JSString, item: Item)]) {
        self.items = items
    }

    mutating func find(_ name: JSString) -> Item? {
        if !built {
            built = true
            for (name, item) in items where exact[name] == nil { exact[name] = item }
        }
        if let item = exact[name] { return item }
        if lower.isEmpty {
            for (name, item) in items {
                let key = lowercased(name)
                if lower[key] == nil { lower[key] = item }
            }
        }
        return lower[lowercased(name)]
    }
}

private final class CheckCache {
    var states: [JSString: FieldState] = [:]
    var nesting = 0
    var fields: NameIndex<Field>
    var parameters: NameIndex<Parameter>

    init(_ env: CheckEnv) {
        fields = NameIndex(env.fields.map { ($0.name, $0) })
        parameters = NameIndex(env.parameters.map { ($0.name, $0) })
    }
}

private let unknown = NodeInfo(dataType: .unknown, level: .constant)

private typealias Part = (info: NodeInfo, span: Span)

private final class Checker {
    private let env: CheckEnv
    private let cache: CheckCache
    private var diagnostics: [CalcDiagnostic] = []
    private var info: [Int: NodeInfo] = [:]
    private var refs: [FieldId] = []
    private var seenRefs: Set<FieldId> = []
    private var parameters: [Id] = []
    private var seenParameters: Set<Id> = []
    /// Set when a referenced calc turned out to depend on itself
    private(set) var foundCycle = false

    init(env: CheckEnv, cache: CheckCache) {
        self.env = env
        self.cache = cache
    }

    func run(_ ast: Expr) -> Checked {
        let root = visit(ast)
        return Checked(
            ast: ast, dataType: root.dataType, level: root.level, refs: refs,
            parameters: parameters, diagnostics: diagnostics, info: info)
    }

    private func error(_ message: String, _ span: Span) {
        diagnostics.append(
            CalcDiagnostic(severity: .error, message: message, from: span.from, to: span.to))
    }

    private func visit(_ expr: Expr) -> NodeInfo {
        let result = visitNode(expr)
        info[expr.id] = result
        return result
    }

    private func visitNode(_ expr: Expr) -> NodeInfo {
        switch expr.kind {
        case .number(_, let isInteger):
            return NodeInfo(dataType: isInteger ? .integer : .float, level: .constant)
        case .string: return NodeInfo(dataType: .string, level: .constant)
        case .boolean: return NodeInfo(dataType: .boolean, level: .constant)
        case .null: return NodeInfo(dataType: .null, level: .constant)
        case .date(_, let hasTime):
            return NodeInfo(dataType: hasTime ? .datetime : .date, level: .constant)
        case .field(let name, let qualifier): return visitField(expr, name, qualifier)
        case .parameter(let name): return visitParameter(expr, name)
        case .unary(let op, let operand): return visitUnary(expr, op, operand)
        case .binary(let op, let left, let right): return visitBinary(expr, op, left, right)
        case .inList(let operand, let values, _): return visitIn(operand, values)
        case .call(let name, let nameSpan, let args): return visitCall(expr, name, nameSpan, args)
        case .ifThen(let branches, let elseExpr): return visitIf(branches, elseExpr)
        case .caseWhen(let subject, let whens, let elseExpr):
            return visitCase(subject, whens, elseExpr)
        case .lod(let type, let dims, let body, _): return visitLod(type, dims, body)
        }
    }

    /// Combines the levels of the parts of one operator, function, IF or CASE. Row-level next to
    /// aggregate is the classic error; the row-level part gets the underline.
    private func mixLevels(_ parts: [Part], in place: String) -> Level {
        let rowPart = parts.first { $0.info.level.isRowLike }
        let aggregatePart = parts.first { $0.info.level.isAggregateLike }
        if let rowPart, aggregatePart != nil {
            error("Cannot mix aggregate and non-aggregate values in \(place).", rowPart.span)
        }
        var level = Level.constant
        for part in parts where part.info.level.rank > level.rank { level = part.info.level }
        return level
    }

    // MARK: References

    private func visitField(_ expr: Expr, _ name: JSString, _ qualifier: JSString?) -> NodeInfo {
        if let qualifier, let dataSourceName = env.dataSourceName,
            lowercased(qualifier) != lowercased(dataSourceName)
        {
            error("Unknown data source [\(qualifier.string)].", expr.span)
            return unknown
        }

        // Exact name first, then case-insensitive
        guard let field = cache.fields.find(name) else {
            error("Unknown field [\(name.string)].", expr.span)
            return unknown
        }

        if seenRefs.insert(field.id).inserted { refs.append(field.id) }
        if case .calc(let calc) = field { return calcFieldInfo(calc, expr.span) }
        return NodeInfo(dataType: CalcType(field.dataType), level: .row)
    }

    /// A calculated field has the type and level of its own formula
    private func calcFieldInfo(_ field: CalcField, _ span: Span) -> NodeInfo {
        let id = field.base.id
        let name = field.base.name.string
        switch cache.states[id] {
        case .checking?, .cycle?:
            foundCycle = true
            error("Circular reference: [\(name)] depends on itself.", span)
            return unknown
        case .error?:
            error("[\(name)] has errors in its formula.", span)
            return unknown
        case .done(let result)?:
            return result
        case nil:
            break
        }

        if cache.nesting >= maxCalcNesting {
            error("[\(name)] has errors in its formula.", span)
            return unknown
        }

        cache.states[id] = .checking
        cache.nesting += 1
        defer { cache.nesting -= 1 }
        let parsed = parse(field.formula)
        var nested: Checker?
        var ok = false
        var result = unknown
        if let ast = parsed.ast {
            let checker = Checker(env: env, cache: cache)
            nested = checker
            let checked = checker.run(ast)
            ok = checked.diagnostics.isEmpty
            let dataType =
                checked.dataType == .unknown || checked.dataType == .null
                ? CalcType(field.base.dataType) : checked.dataType
            result = NodeInfo(dataType: dataType, level: checked.level)
        }

        if ok {
            cache.states[id] = .done(result)
            return result
        }
        if nested?.foundCycle == true {
            cache.states[id] = .cycle
            foundCycle = true
            error("Circular reference: [\(name)] depends on itself.", span)
        } else {
            cache.states[id] = .error
            error("[\(name)] has errors in its formula.", span)
        }
        return unknown
    }

    private func visitParameter(_ expr: Expr, _ name: JSString) -> NodeInfo {
        guard let parameter = cache.parameters.find(name) else {
            error("Unknown parameter [Parameters].[\(name.string)].", expr.span)
            return unknown
        }
        if seenParameters.insert(parameter.id).inserted { parameters.append(parameter.id) }
        return NodeInfo(dataType: CalcType(parameter.dataType), level: .constant)
    }

    // MARK: Operators

    private func visitUnary(_ expr: Expr, _ op: UnaryOp, _ operandExpr: Expr) -> NodeInfo {
        let operand = visit(operandExpr)
        let type = operand.dataType
        if type == .unknown || type == .null { return operand }

        if op == .negate {
            if type.isNumeric { return operand }
            error("Can't negate a \(type.rawValue) value.", expr.span)
            return NodeInfo(dataType: .unknown, level: operand.level)
        }

        if type != .boolean {
            error("NOT needs a boolean value, found \(type.rawValue).", operandExpr.span)
            return NodeInfo(dataType: .unknown, level: operand.level)
        }
        return operand
    }

    private func visitBinary(_ expr: Expr, _ op: BinaryOp, _ leftExpr: Expr, _ rightExpr: Expr)
        -> NodeInfo
    {
        let left = visit(leftExpr)
        let right = visit(rightExpr)
        let place = op.isLogical ? op.rawValue : "'\(op.rawValue)'"
        let level = mixLevels(
            [(left, leftExpr.span), (right, rightExpr.span)], in: place)
        let l = left.dataType
        let r = right.dataType
        if l == .unknown || r == .unknown { return NodeInfo(dataType: .unknown, level: level) }

        if op.isLogical {
            var ok = true
            for (side, type) in [(leftExpr, l), (rightExpr, r)]
            where type != .boolean && type != .null {
                error("\(op.rawValue) needs boolean values, found \(type.rawValue).", side.span)
                ok = false
            }
            return NodeInfo(dataType: ok ? .boolean : .unknown, level: level)
        }
        if op.isComparison {
            if unifyTypes(l, r) == nil {
                error("Can't compare \(l.rawValue) and \(r.rawValue) values.", expr.span)
                return NodeInfo(dataType: .unknown, level: level)
            }
            return NodeInfo(dataType: .boolean, level: level)
        }
        guard let type = arithmeticType(op, l, r) else {
            error(
                "Can't use '\(op.rawValue)' with \(l.rawValue) and \(r.rawValue) values.",
                expr.span)
            return NodeInfo(dataType: .unknown, level: level)
        }
        return NodeInfo(dataType: type, level: level)
    }

    private func visitIn(_ operandExpr: Expr, _ valueExprs: [Expr]) -> NodeInfo {
        let operand = visit(operandExpr)
        let values = valueExprs.map { visit($0) }
        let level = mixLevels(
            [(operand, operandExpr.span)]
                + zip(values, valueExprs).map { ($0, $1.span) }, in: "IN")

        var ok = true
        for (value, valueExpr) in zip(values, valueExprs)
        where unifyTypes(operand.dataType, value.dataType) == nil {
            error(
                "Can't compare \(operand.dataType.rawValue) and \(value.dataType.rawValue) values.",
                valueExpr.span)
            ok = false
        }
        return NodeInfo(dataType: ok ? .boolean : .unknown, level: level)
    }

    // MARK: Functions

    private func visitCall(_ expr: Expr, _ name: String, _ nameSpan: Span, _ argExprs: [Expr])
        -> NodeInfo
    {
        let args = argExprs.map { visit($0) }
        guard let def = findFunction(upperCased: name) else {
            error("Unknown function \(name).", nameSpan)
            return unknown
        }

        guard let signature = def.signatures.first(where: { $0.argumentRange.contains(args.count) })
        else {
            let counts = def.signatures.flatMap { Array($0.argumentRange) }
            error(
                "\(def.name) expects \(describeCounts(counts)), found \(args.count).", expr.span)
            return unknown
        }

        let dataType = callType(def, signature, argExprs, args)
        let level = callLevel(def, signature.level, argExprs, args)
        return NodeInfo(dataType: dataType, level: level)
    }

    /// Checks the argument types against the signature and works out the return type
    private func callType(
        _ def: FunctionDef, _ signature: FunctionSignature, _ argExprs: [Expr], _ args: [NodeInfo]
    ) -> CalcType {
        // What the T, N and D type variables settled on
        var boundT = CalcType.null
        var boundN = CalcType.null
        var boundD = CalcType.null
        var failed = false

        for (i, arg) in args.enumerated() {
            let param = signature.params[i]
            let node = argExprs[i]
            let type = arg.dataType
            if type == .unknown {
                failed = true
                continue
            }

            func mismatch(_ expected: String) {
                error(
                    "Argument \(i + 1) of \(def.name) must be \(expected), found \(type.rawValue).",
                    node.span)
                failed = true
            }

            switch param.type {
            case .any:
                break
            case .number, .n:
                if type != .null && !type.isNumeric {
                    mismatch(typeNames[.number]!)
                } else if param.type == .n {
                    boundN = unifyTypes(boundN, type) ?? .float
                }
            case .date, .d:
                if type != .null && !type.isDateLike {
                    mismatch(typeNames[.date]!)
                } else if param.type == .d {
                    boundD = unifyTypes(boundD, type) ?? .datetime
                }
            case .boolean:
                if type != .null && type != .boolean { mismatch(typeNames[.boolean]!) }
            case .string:
                if type != .null && type != .string { mismatch(typeNames[.string]!) }
            case .datepart, .order:
                if type != .null && type != .string {
                    mismatch(typeNames[.string]!)
                } else {
                    checkWord(param.type, node)
                }
            case .t:
                if let unified = unifyTypes(boundT, type) {
                    boundT = unified
                } else {
                    error(
                        "Arguments of \(def.name) must have the same type, found \(boundT.rawValue) and \(type.rawValue).",
                        node.span)
                    failed = true
                }
            }
        }

        if failed { return .unknown }
        switch signature.returns {
        case .t: return boundT
        case .n: return boundN
        case .d: return boundD
        case .string: return .string
        case .integer: return .integer
        case .float: return .float
        case .boolean: return .boolean
        case .date: return .date
        case .datetime: return .datetime
        }
    }

    /// A date part or sort order written as a literal must be a word we know
    private func checkWord(_ kind: ParamType, _ node: Expr) {
        guard case .string(let value) = node.kind else { return }
        let word = lowercased(value).string
        if kind == .datepart && !datePartWords.contains(word) {
            error(
                "Unknown date part '\(value.string)'. Use one of: \(datePartWords.joined(separator: ", ")).",
                node.span)
        }
        if kind == .order && !sortOrderWords.contains(word) {
            error("Unknown sort order '\(value.string)'. Use 'asc' or 'desc'.", node.span)
        }
    }

    private func callLevel(
        _ def: FunctionDef, _ level: FunctionLevel, _ argExprs: [Expr], _ args: [NodeInfo]
    ) -> Level {
        switch level {
        case .row:
            return mixLevels(
                args.indices.map { (args[$0], argExprs[$0].span) }, in: def.name)
        case .aggregate:
            if let index = args.firstIndex(where: { $0.level.isAggregateLike }) {
                error(
                    "Argument to \(def.name) is already an aggregation and can't be aggregated again.",
                    argExprs[index].span)
            }
            return .aggregate
        case .tableCalc:
            // Table calcs run on aggregated marks, so row-level input has no meaning
            if let index = args.firstIndex(where: { $0.level.isRowLike }) {
                error(
                    "\(def.name) is a table calculation, so its arguments must be aggregated, like SUM([Sales]).",
                    argExprs[index].span)
            }
            return .tableCalc
        }
    }

    // MARK: IF and CASE

    private func visitIf(_ branches: [IfBranch], _ elseExpr: Expr?) -> NodeInfo {
        var parts: [Part] = []
        var results: [Part] = []

        for (i, branch) in branches.enumerated() {
            let condition = visit(branch.condition)
            let type = condition.dataType
            if type != .boolean && type != .null && type != .unknown {
                let keyword = i == 0 ? "IF" : "ELSEIF"
                error(
                    "The \(keyword) condition must be a boolean, found \(type.rawValue).",
                    branch.condition.span)
            }
            parts.append((condition, branch.condition.span))
            results.append((visit(branch.then), branch.then.span))
        }
        if let elseExpr { results.append((visit(elseExpr), elseExpr.span)) }

        let level = mixLevels(parts + results, in: "IF")
        return NodeInfo(dataType: resultType(results, in: "IF"), level: level)
    }

    private func visitCase(_ subjectExpr: Expr, _ whens: [WhenBranch], _ elseExpr: Expr?)
        -> NodeInfo
    {
        let subject = visit(subjectExpr)
        var parts: [Part] = [(subject, subjectExpr.span)]
        var results: [Part] = []

        for when in whens {
            let value = visit(when.value)
            if unifyTypes(subject.dataType, value.dataType) == nil {
                error(
                    "Can't compare \(subject.dataType.rawValue) and \(value.dataType.rawValue) values in CASE.",
                    when.value.span)
            }
            parts.append((value, when.value.span))
            results.append((visit(when.then), when.then.span))
        }
        if let elseExpr { results.append((visit(elseExpr), elseExpr.span)) }

        let level = mixLevels(parts + results, in: "CASE")
        return NodeInfo(dataType: resultType(results, in: "CASE"), level: level)
    }

    /// All branches of IF or CASE must return the same type
    private func resultType(_ results: [Part], in place: String) -> CalcType {
        var type = CalcType.null
        for result in results {
            guard let unified = unifyTypes(type, result.info.dataType) else {
                error(
                    "All results of \(place) must have the same type, found \(type.rawValue) and \(result.info.dataType.rawValue).",
                    result.span)
                return .unknown
            }
            type = unified
        }
        return type
    }

    // MARK: Level of detail

    private func visitLod(_ type: LodType, _ dims: [Expr], _ bodyExpr: Expr) -> NodeInfo {
        for dim in dims {
            let info = visit(dim)
            if info.level == .tableCalc {
                error(
                    "Table calculations can't be used inside a level of detail expression.",
                    dim.span)
            } else if info.level != .row && info.level != .constant {
                error(
                    "Dimensions of a level of detail expression must be row-level, not aggregated.",
                    dim.span)
            }
        }

        let body = visit(bodyExpr)
        if body.level == .tableCalc {
            error(
                "Table calculations can't be used inside a level of detail expression.",
                bodyExpr.span)
        } else if body.level != .aggregate {
            error(
                "The body of a level of detail expression must be an aggregation, like SUM([Sales]).",
                bodyExpr.span)
        }

        // FIXED results are row-level columns; INCLUDE and EXCLUDE depend on the view
        return NodeInfo(dataType: body.dataType, level: type == .fixed ? .row : .viewLod)
    }
}
