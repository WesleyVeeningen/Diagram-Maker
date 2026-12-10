import DMCore
import DMSpec

// Pratt parser for the calc language (port of src/calc/parser.ts; grammar:
// docs/recon/calculations.md §1.2).
//
// Precedence, loosest to tightest: OR, AND, NOT, comparisons and IN, + -, * / %, ^, unary minus.
// Unary minus binds tighter than ^, so -2^2 = (-2)^2 = 4, and ^ is left-associative, both as in
// the recon grammar. Comparisons don't chain: a < b < c is an error.

public struct ParseResult: Hashable, Sendable {
    public var ast: Expr?
    public var diagnostics: [CalcDiagnostic]
}

/// How deep the parser recurses for parentheses, function arguments, `NOT` and unary minus. The
/// web has no limit and would run out of stack (a `RangeError`) on enough of them; here it is an
/// error like any other, since a trap would take the whole app down.
let maxNesting = 200

/// Parses a formula. It stops at the first syntax error and never traps, whatever it is given.
public func parse(_ source: JSString) -> ParseResult {
    parseOnStack(source.units)
}

public func parse(_ source: String) -> ParseResult {
    parseOnStack(Array(source.utf16))
}

private func parseOnStack(_ units: [UInt16]) -> ParseResult {
    if units.count <= smallFormulaUnits { return parse(units: units) }
    return onLargeStack { parse(units: units) }
}

func parse(units: [UInt16]) -> ParseResult {
    do {
        let parser = Parser(length: units.count, tokens: try tokenize(units: units))
        return ParseResult(ast: try parser.parseCalculation(), diagnostics: [])
    } catch {
        // Only the lexer and the parser throw, and both throw this
        let syntax = error as? CalcSyntaxError
        return ParseResult(
            ast: nil,
            diagnostics: [
                CalcDiagnostic(
                    severity: .error, message: syntax?.message ?? "The calculation can't be read.",
                    from: syntax?.from ?? 0, to: syntax?.to ?? units.count)
            ])
    }
}

// Binding powers for infix operators. Left-associative operators parse their right side one
// step tighter.
private let orPower = 10
private let andPower = 20
private let notPower = 30
private let comparisonPower = 40
private let additivePower = 50
private let multiplicativePower = 60
private let powerPower = 70
private let unaryMinusPower = 80

private let comparisons: [String: BinaryOp] = [
    "=": .equal, "==": .equal, "!=": .notEqual, "<>": .notEqual, "<": .less, "<=": .lessOrEqual,
    ">": .greater, ">=": .greaterOrEqual,
]

/// How a token is named in error messages
private func describe(_ token: Token) -> String {
    if token.type == .end { return "the end of the calculation" }
    return "'\(token.text.string)'"
}

private func isComparison(_ token: Token) -> Bool {
    token.type == .operator && comparisons[token.value.string] != nil
}

/// The ISO forms we accept between # signs, as `(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?`
private struct DateParts {
    var year = 0, month = 0, day = 0
    var time: (hour: Int, minute: Int, second: Int?)?
}

private func matchDate(_ units: [UInt16]) -> DateParts? {
    var index = 0
    func digits(_ count: Int) -> Int? {
        guard index + count <= units.count else { return nil }
        var value = 0
        for offset in 0..<count {
            let unit = units[index + offset]
            guard unit >= 0x30 && unit <= 0x39 else { return nil }
            value = value * 10 + Int(unit - 0x30)
        }
        index += count
        return value
    }
    func skip(_ allowed: UInt16...) -> Bool {
        guard index < units.count, allowed.contains(units[index]) else { return false }
        index += 1
        return true
    }

    var parts = DateParts()
    guard let year = digits(4), skip(0x2D), let month = digits(2), skip(0x2D), let day = digits(2)
    else { return nil }
    parts.year = year
    parts.month = month
    parts.day = day
    if index == units.count { return parts }

    guard skip(0x20, 0x54), let hour = digits(2), skip(0x3A), let minute = digits(2) else {
        return nil
    }
    var second: Int?
    if skip(0x3A) {
        guard let value = digits(2) else { return nil }
        second = value
    }
    guard index == units.count else { return nil }
    parts.time = (hour, minute, second)
    return parts
}

private func pad(_ value: Int, _ width: Int) -> String {
    let text = String(value)
    return String(repeating: "0", count: max(0, width - text.count)) + text
}

/// Turns the text between # signs into ISO text, or nil when it isn't a real date
private func parseDate(_ text: JSString) -> (value: String, hasTime: Bool)? {
    guard let parts = matchDate(text.units) else { return nil }

    // The web rejects 2023-02-30 and friends by round-tripping through Date, and a year below 100
    // too (`Date.UTC` reads 0 to 99 as 1900 to 1999). Same answers here.
    guard parts.year >= 100, (1...12).contains(parts.month),
        (1...CivilDate.daysInMonth(year: parts.year, month: parts.month)).contains(parts.day)
    else { return nil }

    let day = "\(pad(parts.year, 4))-\(pad(parts.month, 2))-\(pad(parts.day, 2))"
    guard let time = parts.time else { return (day, false) }
    let second = time.second ?? 0
    guard time.hour <= 23, time.minute <= 59, second <= 59 else { return nil }
    return ("\(day)T\(pad(time.hour, 2)):\(pad(time.minute, 2)):\(pad(second, 2))", true)
}

private final class Parser {
    private let length: Int
    private let tokens: [Token]
    private var index = 0
    private var nextId = 0
    private var nesting = 0

    init(length: Int, tokens: [Token]) {
        self.length = length
        self.tokens = tokens
    }

    func parseCalculation() throws -> Expr {
        if peek().type == .end {
            throw CalcSyntaxError("The calculation is empty.", from: 0, to: length)
        }
        let expr = try parseExpression(0)
        let next = peek()
        if next.type != .end {
            throw fail(
                "Expected an operator or the end of the calculation, found \(describe(next)).",
                next.span)
        }
        return expr
    }

    // MARK: Nodes

    private func node(_ kind: ExprKind, from: Int, to: Int, children: [Expr] = []) -> Expr {
        defer { nextId += 1 }
        return Expr(
            id: nextId, span: Span(from: from, to: to), kind: kind,
            depth: 1 + (children.map(\.depth).max() ?? 0))
    }

    private func checkDepth(_ expr: Expr) throws {
        if expr.depth > maxExpressionDepth {
            throw CalcSyntaxError(
                "The calculation is nested too deeply.", from: expr.from, to: expr.to)
        }
    }

    // MARK: Token helpers

    private func peek(_ offset: Int = 0) -> Token {
        tokens[min(index + offset, tokens.count - 1)]
    }

    @discardableResult
    private func advance() -> Token {
        let token = peek()
        if token.type != .end { index += 1 }
        return token
    }

    private func isKeyword(_ keyword: String, _ token: Token? = nil) -> Bool {
        let token = token ?? peek()
        return token.type == .keyword && token.value.units.elementsEqual(keyword.utf16)
    }

    private func isPunctuation(_ char: UInt16, _ token: Token? = nil) -> Bool {
        let token = token ?? peek()
        return token.type == .punctuation && token.value.units.count == 1
            && token.value.units[0] == char
    }

    private func fail(_ message: String, _ span: Span) -> CalcSyntaxError {
        CalcSyntaxError(message, from: span.from, to: span.to)
    }

    @discardableResult
    private func expectKeyword(_ keyword: String, _ message: String) throws -> Token {
        let token = peek()
        if !isKeyword(keyword) { throw fail("\(message), found \(describe(token)).", token.span) }
        return advance()
    }

    @discardableResult
    private func expectPunctuation(_ char: UInt16, _ message: String) throws -> Token {
        let token = peek()
        if !isPunctuation(char) { throw fail("\(message), found \(describe(token)).", token.span) }
        return advance()
    }

    // MARK: Expressions

    private func parseExpression(_ minPower: Int) throws -> Expr {
        nesting += 1
        defer { nesting -= 1 }
        if nesting > maxNesting {
            let token = peek()
            throw fail("The calculation is nested too deeply.", token.span)
        }

        var left = try parsePrefix()
        // Set when `left` is a comparison built in this loop, to stop a < b < c
        var leftIsComparison = false

        while true {
            let token = peek()

            if token.type == .keyword, isKeyword("OR", token) || isKeyword("AND", token) {
                let isOr = isKeyword("OR", token)
                let power = isOr ? orPower : andPower
                if power < minPower { break }
                advance()
                let right = try parseExpression(power + 1)
                left = try binary(isOr ? .or : .and, left, right)
                leftIsComparison = false
                continue
            }

            // Comparisons, IN and NOT IN share one level
            let isIn = isKeyword("IN") || (isKeyword("NOT") && isKeyword("IN", peek(1)))
            if isComparison(token) || isIn || isKeyword("NOT") {
                if comparisonPower < minPower { break }
                if isKeyword("NOT") && !isIn {
                    throw fail("Expected IN after NOT, found \(describe(peek(1))).", peek(1).span)
                }
                if leftIsComparison {
                    throw fail(
                        "Comparisons can't be chained. Join them with AND, like a < b AND b < c.",
                        token.span)
                }
                left = isIn ? try parseIn(left) : try parseComparison(left)
                leftIsComparison = true
                continue
            }

            if token.type == .operator {
                guard let op = BinaryOp(rawValue: token.value.string),
                    let power = arithmeticPower(op), power >= minPower
                else { break }
                advance()
                let right = try parseExpression(power + 1)
                left = try binary(op, left, right)
                leftIsComparison = false
                continue
            }

            break
        }

        return left
    }

    private func arithmeticPower(_ op: BinaryOp) -> Int? {
        switch op {
        case .add, .subtract: additivePower
        case .multiply, .divide, .modulo: multiplicativePower
        case .power: powerPower
        default: nil
        }
    }

    private func binary(_ op: BinaryOp, _ left: Expr, _ right: Expr) throws -> Expr {
        let expr = node(
            .binary(op, left, right), from: left.from, to: right.to, children: [left, right])
        try checkDepth(expr)
        return expr
    }

    private func parseComparison(_ left: Expr) throws -> Expr {
        let token = advance()
        let right = try parseExpression(comparisonPower + 1)
        return try binary(comparisons[token.value.string]!, left, right)
    }

    /// `x IN (a, b, c)` and `x NOT IN (a, b, c)`
    private func parseIn(_ operand: Expr) throws -> Expr {
        let negated = isKeyword("NOT")
        if negated { advance() }
        advance()

        try expectPunctuation(0x28, "Expected ( after IN")
        var values = [try parseExpression(0)]
        while isPunctuation(0x2C) {
            advance()
            values.append(try parseExpression(0))
        }
        let close = try expectPunctuation(0x29, "Expected , or ) in the IN list")
        let expr = node(
            .inList(operand: operand, values: values, negated: negated), from: operand.from,
            to: close.to, children: [operand] + values)
        try checkDepth(expr)
        return expr
    }

    private func parsePrefix() throws -> Expr {
        let token = peek()

        switch token.type {
        case .number:
            advance()
            let isInteger = token.text.units.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
            // Number(text): the lexer only produces text a double can read. A huge exponent is
            // infinity, as in JavaScript.
            let value = Double(token.text.string) ?? .infinity
            return node(.number(value, isInteger: isInteger), from: token.from, to: token.to)
        case .string:
            advance()
            return node(.string(token.value), from: token.from, to: token.to)
        case .date:
            advance()
            guard let date = parseDate(token.value) else {
                throw fail(
                    "Invalid date \(token.text.string). Write dates as #YYYY-MM-DD# or #YYYY-MM-DD HH:MM:SS#.",
                    token.span)
            }
            return node(.date(date.value, hasTime: date.hasTime), from: token.from, to: token.to)
        case .field:
            return try parseFieldRef()
        case .identifier:
            // A name followed by ( is a function call, otherwise a field without brackets
            if isPunctuation(0x28, peek(1)) { return try parseCall() }
            advance()
            return node(
                .field(name: token.text, qualifier: nil), from: token.from, to: token.to)
        case .keyword:
            return try parseKeywordPrefix(token)
        case .operator:
            if token.value.units.first == 0x2D {
                advance()
                let operand = try parseExpression(unaryMinusPower)
                let expr = node(
                    .unary(.negate, operand), from: token.from, to: operand.to,
                    children: [operand])
                try checkDepth(expr)
                return expr
            }
        case .punctuation:
            if token.value.units.first == 0x28 {
                advance()
                let inner = try parseExpression(0)
                try expectPunctuation(0x29, "Expected ) to close (")
                return inner
            }
            if token.value.units.first == 0x7B { return try parseLod() }
        case .end:
            break
        }

        throw fail("Expected an expression, found \(describe(token)).", token.span)
    }

    private func parseKeywordPrefix(_ token: Token) throws -> Expr {
        switch token.value.string {
        case "TRUE", "FALSE":
            advance()
            return node(
                .boolean(token.value == "TRUE"), from: token.from, to: token.to)
        case "NULL":
            advance()
            return node(.null, from: token.from, to: token.to)
        case "NOT":
            advance()
            let operand = try parseExpression(notPower + 1)
            let expr = node(
                .unary(.not, operand), from: token.from, to: operand.to, children: [operand])
            try checkDepth(expr)
            return expr
        case "IF":
            return try parseIf()
        case "CASE":
            return try parseCase()
        default:
            throw fail("Expected an expression, found \(describe(token)).", token.span)
        }
    }

    /// `[Field]`, `[Source].[Field]` or `[Parameters].[Name]`
    private func parseFieldRef() throws -> Expr {
        let first = advance()
        if !isPunctuation(0x2E) {
            return node(.field(name: first.value, qualifier: nil), from: first.from, to: first.to)
        }

        advance()
        let second = peek()
        if second.type != .field {
            throw fail("Expected a [field] after '.', found \(describe(second)).", second.span)
        }
        advance()
        if lowercased(first.value) == JSString("parameters") {
            return node(.parameter(name: second.value), from: first.from, to: second.to)
        }
        return node(
            .field(name: second.value, qualifier: first.value), from: first.from, to: second.to)
    }

    private func parseCall() throws -> Expr {
        let nameToken = advance()
        advance()
        var args: [Expr] = []

        if !isPunctuation(0x29) {
            args.append(try parseExpression(0))
            while isPunctuation(0x2C) {
                advance()
                args.append(try parseExpression(0))
            }
        }
        let name = nameToken.text.string.uppercased()
        let close = try expectPunctuation(0x29, "Expected , or ) in the arguments of \(name)")
        let expr = node(
            .call(name: name, nameSpan: nameToken.span, args: args), from: nameToken.from,
            to: close.to, children: args)
        try checkDepth(expr)
        return expr
    }

    /// IF c THEN a [ELSEIF c THEN b]... [ELSE d] END
    private func parseIf() throws -> Expr {
        let start = advance()
        var branches: [IfBranch] = []

        let condition = try parseExpression(0)
        try expectKeyword("THEN", "Expected THEN after the IF condition")
        branches.append(IfBranch(condition: condition, then: try parseExpression(0)))

        while isKeyword("ELSEIF") {
            advance()
            let elseIfCondition = try parseExpression(0)
            try expectKeyword("THEN", "Expected THEN after the ELSEIF condition")
            branches.append(IfBranch(condition: elseIfCondition, then: try parseExpression(0)))
        }

        var elseExpr: Expr?
        if isKeyword("ELSE") {
            advance()
            elseExpr = try parseExpression(0)
        }

        let end = try expectKeyword("END", "Expected ELSEIF, ELSE or END to close IF")
        let children = branches.flatMap { [$0.condition, $0.then] } + (elseExpr.map { [$0] } ?? [])
        let expr = node(
            .ifThen(branches: branches, else: elseExpr), from: start.from, to: end.to,
            children: children)
        try checkDepth(expr)
        return expr
    }

    /// CASE x WHEN v THEN a [WHEN v THEN b]... [ELSE c] END
    private func parseCase() throws -> Expr {
        let start = advance()
        let subject = try parseExpression(0)
        var whens: [WhenBranch] = []

        if !isKeyword("WHEN") {
            throw fail(
                "Expected WHEN after the CASE value, found \(describe(peek())).", peek().span)
        }
        while isKeyword("WHEN") {
            advance()
            let value = try parseExpression(0)
            try expectKeyword("THEN", "Expected THEN after the WHEN value")
            whens.append(WhenBranch(value: value, then: try parseExpression(0)))
        }

        var elseExpr: Expr?
        if isKeyword("ELSE") {
            advance()
            elseExpr = try parseExpression(0)
        }

        let end = try expectKeyword("END", "Expected WHEN, ELSE or END to close CASE")
        let children =
            [subject] + whens.flatMap { [$0.value, $0.then] } + (elseExpr.map { [$0] } ?? [])
        let expr = node(
            .caseWhen(subject: subject, whens: whens, else: elseExpr), from: start.from,
            to: end.to, children: children)
        try checkDepth(expr)
        return expr
    }

    /// { FIXED [a], [b] : SUM(x) }, { INCLUDE ... }, { EXCLUDE ... } or { SUM(x) }
    private func parseLod() throws -> Expr {
        let open = advance()
        let keyword = peek()

        if keyword.type == .keyword,
            let type = ["FIXED": LodType.fixed, "INCLUDE": .include, "EXCLUDE": .exclude][
                keyword.value.string]
        {
            advance()
            var dims: [Expr] = []
            if !isPunctuation(0x3A) {
                dims.append(try parseExpression(0))
                while isPunctuation(0x2C) {
                    advance()
                    dims.append(try parseExpression(0))
                }
            }
            try expectPunctuation(
                0x3A, "Expected , or : after the \(keyword.value.string) dimensions")
            let body = try parseExpression(0)
            let close = try expectPunctuation(
                0x7D, "Expected } to close the level of detail expression")
            let expr = node(
                .lod(type: type, dims: dims, body: body, implicit: false), from: open.from,
                to: close.to, children: dims + [body])
            try checkDepth(expr)
            return expr
        }

        // Table-scoped: { SUM([Sales]) } is a FIXED with no dimensions
        let body = try parseExpression(0)
        let close = try expectPunctuation(
            0x7D, "Expected } to close the level of detail expression")
        let expr = node(
            .lod(type: .fixed, dims: [], body: body, implicit: true), from: open.from,
            to: close.to, children: [body])
        try checkDepth(expr)
        return expr
    }
}
