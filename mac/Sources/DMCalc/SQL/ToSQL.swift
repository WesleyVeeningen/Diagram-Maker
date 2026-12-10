import DMCore
import DMSpec

// A checked calc AST → one DuckDB SQL expression (port of src/calc/sql/toSql.ts; architecture.md
// §4.3, §7.2). Row-level calcs become an expression per source row, aggregate calcs an expression
// over the rows of a mark. Where the expression goes in the query is the compiler's business.
//
// Semantics we spell out instead of trusting DuckDB defaults (calculations.md §1.3):
// - x / 0 is NULL: the divisor goes through NULLIF(divisor, 0)
// - integer / integer is a float (DuckDB's / already is); DIV() is the integer division
// - integer + - * widen to BIGINT first, so two INTEGER columns can't overflow 32 bits
// - arithmetic and comparisons with a NULL operand are NULL; AND / OR are three-valued
// - IF and CASE fall through to ELSE on a NULL condition (SQL CASE already does)
// - date + number adds days, date - date counts days

/// What a calc can read. Every field is read through `readField`, except calculated fields, whose
/// formulas are compiled and inlined here.
public struct SqlScope: Sendable {
    public var fields: [Field]
    public var parameters: [Parameter]
    public var weekStart: WeekStart
    /// When set, `[Name].[Field]` must use this data source name as qualifier
    public var dataSourceName: JSString?
    /// SQL for one row's value of a field that isn't a calc. Defaults to `readColumn`.
    public var readField: (@Sendable (Field) -> Result<String, CalcSqlError>)?
    /// Level of detail expressions (#107) take over nodes through this. It sees every node first;
    /// nil means "compile it the usual way".
    public var translate: (@Sendable (Expr, any NodeTranslator) throws -> String?)?

    public init(
        fields: [Field], parameters: [Parameter], weekStart: WeekStart,
        dataSourceName: JSString? = nil,
        readField: (@Sendable (Field) -> Result<String, CalcSqlError>)? = nil,
        translate: (@Sendable (Expr, any NodeTranslator) throws -> String?)? = nil
    ) {
        self.fields = fields
        self.parameters = parameters
        self.weekStart = weekStart
        self.dataSourceName = dataSourceName
        self.readField = readField
        self.translate = translate
    }
}

/// What `translate` gets: the checked formula the node belongs to (an inlined calc has its own),
/// and a way to compile other nodes of it with the same scope
public protocol NodeTranslator: AnyObject {
    var checked: Checked { get }
    var scope: SqlScope { get }
    func visit(_ expr: Expr) throws -> String
}

public enum SqlResult: Sendable {
    case ok(sql: String, dataType: CalcType, level: Level)
    case failed([CalcDiagnostic])

    public var isOK: Bool {
        if case .ok = self { return true }
        return false
    }

    public var sql: String? {
        if case .ok(let sql, _, _) = self { return sql }
        return nil
    }

    public var diagnostics: [CalcDiagnostic] {
        if case .failed(let diagnostics) = self { return diagnostics }
        return []
    }
}

/// The calc SQL can't grow without bound: nested calcs are inlined, and some functions repeat
/// their arguments, so a formula built to blow up is stopped here
public let maxSqlLength = 200_000

/// Column fields, read by id from the data source view (`dsv_<id>`)
public func readColumn(_ field: Field) -> Result<String, CalcSqlError> {
    if case .column = field {
        do { return .success(try quoteIdentifier(field.id.string)) } catch let error as CalcSqlError
        {
            return .failure(error)
        } catch { return .failure(CalcSqlError("\(error)")) }
    }
    return .failure(CalcSqlError("[\(field.name.string)] can't be used in a calculation yet."))
}

public func checkEnv(_ scope: SqlScope, fieldId: Id? = nil) -> CheckEnv {
    CheckEnv(
        fields: scope.fields, parameters: scope.parameters, dataSourceName: scope.dataSourceName,
        fieldId: fieldId)
}

/// Parse, check and compile a formula in one go
public func formulaToSql(_ source: JSString, _ scope: SqlScope, fieldId: Id? = nil) -> SqlResult {
    let parsed = parse(source)
    guard let ast = parsed.ast else { return .failed(parsed.diagnostics) }
    return toSql(check(ast, checkEnv(scope, fieldId: fieldId)), scope)
}

public func formulaToSql(_ source: String, _ scope: SqlScope, fieldId: Id? = nil) -> SqlResult {
    formulaToSql(JSString(source), scope, fieldId: fieldId)
}

/// A calculated field's formula as SQL
public func calcFieldToSql(_ field: CalcField, _ scope: SqlScope) -> SqlResult {
    formulaToSql(field.formula, scope, fieldId: field.base.id)
}

public func toSql(_ checked: Checked, _ scope: SqlScope) -> SqlResult {
    if checked.diagnostics.contains(where: { $0.severity == .error }) {
        return .failed(checked.diagnostics)
    }
    return runTranslator(checked, scope, root: nil)
}

/// One node of a checked formula, like the body of an LOD, compiled on its own
public func exprToSql(_ checked: Checked, _ expr: Expr, _ scope: SqlScope) -> SqlResult {
    runTranslator(checked, scope, root: expr)
}

private func runTranslator(_ checked: Checked, _ scope: SqlScope, root: Expr?) -> SqlResult {
    let node = root ?? checked.ast
    // Compiling recurses over the tree, and over the trees of the calcs it inlines
    let hasCalcs = scope.fields.contains {
        if case .calc = $0 { true } else { false }
    }
    if node.depth <= 8 && !hasCalcs {
        return Translator(checked, scope, cache: CalcCache(), stack: []).run(node)
    }
    return onLargeStack {
        Translator(checked, scope, cache: CalcCache(), stack: []).run(node)
    }
}

/// A calculated field compiled while compiling another, so every use inlines the same SQL
private final class CalcCache {
    var results: [Id: Result<String, CalcSqlError>] = [:]
}

private final class Translator: NodeTranslator, @unchecked Sendable {
    let checked: Checked
    let scope: SqlScope
    private let cache: CalcCache
    /// Calcs being compiled right now, outermost first, to stop a cycle the checker missed
    private let stack: [Id]

    init(_ checked: Checked, _ scope: SqlScope, cache: CalcCache, stack: [Id]) {
        self.checked = checked
        self.scope = scope
        self.cache = cache
        self.stack = stack
    }

    func run(_ root: Expr) -> SqlResult {
        do {
            let sql = try visit(root)
            if sql.utf16.count > maxSqlLength {
                throw CalcSqlError("This calculation is too complex.", at: root.span)
            }
            let info = checked.info[root.id]
            return .ok(
                sql: sql, dataType: info?.dataType ?? checked.dataType,
                level: info?.level ?? checked.level)
        } catch let error as CalcSqlError {
            let span = error.span ?? root.span
            return .failed([
                CalcDiagnostic(
                    severity: .error, message: error.message, from: span.from, to: span.to)
            ])
        } catch {
            return .failed([
                CalcDiagnostic(
                    severity: .error, message: "\(error)", from: root.span.from, to: root.span.to)
            ])
        }
    }

    private func typeOf(_ expr: Expr) -> CalcType { checked.info[expr.id]?.dataType ?? .unknown }
    private func levelOf(_ expr: Expr) -> Level { checked.info[expr.id]?.level ?? .constant }

    /// Quoting failures (a NUL in a string, an infinite number) point at the literal
    private func at<T>(_ span: Span, _ build: () throws -> T) throws -> T {
        do {
            return try build()
        } catch var error as CalcSqlError where error.span == nil {
            error.span = span
            throw error
        }
    }

    func visit(_ expr: Expr) throws -> String {
        if let custom = try scope.translate?(expr, self) { return custom }
        switch expr.kind {
        case .number(let value, let isInteger):
            return try at(expr.span) { try numberLiteral(value, isInteger: isInteger) }
        case .string(let value):
            return try at(expr.span) { try stringLiteral(value) }
        case .boolean(let value):
            return value ? "TRUE" : "FALSE"
        case .null:
            return "NULL"
        case .date(let value, let hasTime):
            return try at(expr.span) { try dateLiteral(value, hasTime: hasTime) }
        case .field(let name, _):
            return try visitField(expr, name)
        case .parameter(let name):
            let lower = lowercased(name)
            guard
                let parameter = scope.parameters.first(where: { $0.name == name })
                    ?? scope.parameters.first(where: { lowercased($0.name) == lower })
            else {
                throw CalcSqlError(
                    "Unknown parameter [Parameters].[\(name.string)].", at: expr.span)
            }
            return try at(expr.span) {
                try scalarLiteral(parameter.value, dataType: parameter.dataType)
            }
        case .unary(let op, let operand):
            let sql = try visit(operand)
            return op == .negate ? "(-\(sql))" : "(NOT \(sql))"
        case .binary(let op, let left, let right):
            return try visitBinary(expr, op, left, right)
        case .inList(let operand, let values, let negated):
            let list = try values.map { try visit($0) }.joined(separator: ", ")
            return "(\(try visit(operand)) \(negated ? "NOT IN" : "IN") (\(list)))"
        case .call(let name, let nameSpan, let args):
            return try visitCall(expr, name, nameSpan, args)
        case .ifThen(let branches, let otherwise):
            let whens = try branches.map {
                "WHEN \(try visit($0.condition)) THEN \(try visit($0.then))"
            }.joined(separator: " ")
            let tail = try otherwise.map { " ELSE \(try visit($0))" } ?? ""
            return "CASE \(whens)\(tail) END"
        case .caseWhen(let subject, let whens, let otherwise):
            let branches = try whens.map {
                "WHEN \(try visit($0.value)) THEN \(try visit($0.then))"
            }.joined(separator: " ")
            let tail = try otherwise.map { " ELSE \(try visit($0))" } ?? ""
            return "CASE \(try visit(subject)) \(branches)\(tail) END"
        case .lod(let type, let dims, let body, _):
            // A column the compiler joins in later (#107)
            return try lodToken(type, dims: dims, body: body, self)
        }
    }

    // MARK: Fields

    private func visitField(_ expr: Expr, _ name: JSString) throws -> String {
        // Same lookup as the checker: exact name first, then case-insensitive
        let lower = lowercased(name)
        guard
            let field = scope.fields.first(where: { $0.name == name })
                ?? scope.fields.first(where: { lowercased($0.name) == lower })
        else { throw CalcSqlError("Unknown field [\(name.string)].", at: expr.span) }

        guard case .calc(let calc) = field else {
            switch (scope.readField ?? readColumn)(field) {
            case .success(let sql): return sql
            case .failure(let error): throw CalcSqlError(error.message, at: expr.span)
            }
        }
        switch inlineCalc(calc) {
        case .success(let sql): return "(\(sql))"
        case .failure(let error): throw CalcSqlError(error.message, at: expr.span)
        }
    }

    /// A calc inside a calc is inlined. Its errors are shown on the reference.
    private func inlineCalc(_ field: CalcField) -> Result<String, CalcSqlError> {
        let id = field.base.id
        if let cached = cache.results[id] { return cached }
        let name = field.base.name.string
        if stack.contains(id) {
            return .failure(CalcSqlError("Circular reference: [\(name)] depends on itself."))
        }

        let result: Result<String, CalcSqlError>
        let parsed = parse(field.formula)
        if let ast = parsed.ast {
            let inner = check(ast, checkEnv(scope, fieldId: id))
            if inner.diagnostics.contains(where: { $0.severity == .error }) {
                result = .failure(CalcSqlError("[\(name)] has errors in its formula."))
            } else {
                let nested = Translator(inner, scope, cache: cache, stack: stack + [id]).run(ast)
                switch nested {
                case .ok(let sql, _, _):
                    result = .success(sql)
                case .failed(let diagnostics):
                    result = .failure(
                        CalcSqlError("[\(name)]: \(diagnostics.first?.message ?? "error")"))
                }
            }
        } else {
            result = .failure(CalcSqlError("[\(name)] has errors in its formula."))
        }
        cache.results[id] = result
        return result
    }

    // MARK: Operators

    private func visitBinary(_ expr: Expr, _ op: BinaryOp, _ leftNode: Expr, _ rightNode: Expr)
        throws -> String
    {
        let left = try visit(leftNode)
        let right = try visit(rightNode)
        // A side that is always NULL takes the type of the other side
        let l = typeOf(leftNode) == .null ? typeOf(rightNode) : typeOf(leftNode)
        let r = typeOf(rightNode) == .null ? l : typeOf(rightNode)

        if op.isLogical { return "(\(left) \(op.rawValue) \(right))" }
        if op.isComparison { return "(\(left) \(op.rawValue) \(right))" }

        // Arithmetic with NULL is NULL, whatever the other side is
        if case .null = leftNode.kind { return "NULL" }
        if case .null = rightNode.kind { return "NULL" }
        func isDate(_ type: CalcType) -> Bool { type == .date || type == .datetime }
        func dateKind(_ type: CalcType) -> DateType { type == .date ? .date : .datetime }
        let isInteger = typeOf(expr) == .integer
        let level = levelOf(expr)

        switch op {
        case .add:
            if l == .string { return "(\(left) || \(right))" }
            if isDate(l) {
                return addDaysSql(left, right, dateKind(l), wholeDays: r == .integer, level)
            }
            if isDate(r) {
                return addDaysSql(right, left, dateKind(r), wholeDays: l == .integer, level)
            }
            return isInteger ? "(CAST(\(left) AS BIGINT) + \(right))" : "(\(left) + \(right))"
        case .subtract:
            if isDate(l) && isDate(r) {
                // Whole days between two dates, fractional days with times
                if l == .date && r == .date { return "date_diff('day', \(right), \(left))" }
                return
                    "((epoch(CAST(\(left) AS TIMESTAMP)) - epoch(CAST(\(right) AS TIMESTAMP))) / 86400)"
            }
            if isDate(l) {
                return addDaysSql(left, "(-\(right))", dateKind(l), wholeDays: r == .integer, level)
            }
            return isInteger ? "(CAST(\(left) AS BIGINT) - \(right))" : "(\(left) - \(right))"
        case .multiply:
            return isInteger ? "(CAST(\(left) AS BIGINT) * \(right))" : "(\(left) * \(right))"
        case .divide:
            return "(\(left) / NULLIF(\(right), 0))"
        case .modulo:
            return "(\(left) % NULLIF(\(right), 0))"
        case .power:
            return "nullif(power(\(left), \(right)), CAST('NaN' AS DOUBLE))"
        default:
            // Logical and comparison operators returned above
            return "(\(left) \(op.rawValue) \(right))"
        }
    }

    // MARK: Functions

    private func visitCall(_ expr: Expr, _ name: String, _ nameSpan: Span, _ argNodes: [Expr])
        throws -> String
    {
        let def = findFunction(upperCased: name)
        if def?.category == .tableCalc {
            // Table calcs run on the marks after the query (architecture.md §7.4). The compiler
            // routes them to the table calc stage, which only sends the aggregate parts of a
            // formula here.
            throw CalcSqlError(
                "\(def!.name) is a table calculation: it runs on the marks, not in SQL.",
                at: nameSpan)
        }
        let signature = def?.signatures.first { $0.argumentRange.contains(argNodes.count) }

        var args: [SqlArg] = []
        for (index, node) in argNodes.enumerated() {
            let type = typeOf(node)
            // A bare NULL argument gets a type, so DuckDB can pick the function overload
            var sql: String
            if type == .null, case .null = node.kind {
                let param = signature.flatMap {
                    index < $0.params.count ? $0.params[index].type : nil
                }
                sql = "CAST(NULL AS \(nullType(param, typeOf(expr))))"
            } else {
                sql = try visit(node)
            }
            args.append(SqlArg(sql: sql, type: type, level: levelOf(node), node: node))
        }

        return try callSql(
            CallContext(
                name: name, nameSpan: nameSpan, node: expr, args: args, returns: typeOf(expr),
                level: levelOf(expr), weekStart: scope.weekStart))
    }
}

/// The SQL type for a NULL passed where a parameter of this type is expected
private func nullType(_ param: ParamType?, _ returns: CalcType) -> String {
    switch param {
    case .number, .n: return "DOUBLE"
    case .boolean: return "BOOLEAN"
    case .date, .d: return "DATE"
    case .t:
        switch returns {
        case .integer: return "BIGINT"
        case .float: return "DOUBLE"
        case .boolean: return "BOOLEAN"
        case .date: return "DATE"
        case .datetime: return "TIMESTAMP"
        default: return "VARCHAR"
        }
    default: return "VARCHAR"
    }
}
