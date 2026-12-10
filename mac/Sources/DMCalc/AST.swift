import DMCore
import Foundation

// The calc language AST (port of src/calc/ast.ts). Every node carries its source span so the
// editor can underline it and later stages (SQL, LOD) can point errors back at the formula.

/// Half-open range of UTF-16 code units in the formula text, the same offsets the web uses, so
/// they map straight onto `NSRange`: `source.slice(from, to)`.
public struct Span: Hashable, Sendable {
    public var from: Int
    public var to: Int

    public init(from: Int, to: Int) {
        self.from = from
        self.to = to
    }

    /// The same range as an `NSRange` over the formula's `NSString`
    public var nsRange: NSRange { NSRange(location: from, length: max(0, to - from)) }
}

/// A problem found while lexing, parsing or checking a formula. The web's `Diagnostic`, under
/// another name because `DMSpec.Diagnostic` (a problem in a workbook, with a JSON path) is the
/// one in scope elsewhere.
public struct CalcDiagnostic: Hashable, Sendable {
    public enum Severity: String, Hashable, Sendable {
        case error, warning
    }

    public var severity: Severity
    public var message: String
    public var from: Int
    public var to: Int

    public init(severity: Severity, message: String, from: Int, to: Int) {
        self.severity = severity
        self.message = message
        self.from = from
        self.to = to
    }

    public var span: Span { Span(from: from, to: to) }
    public var nsRange: NSRange { span.nsRange }
}

public enum UnaryOp: String, Hashable, Sendable {
    case negate = "-"
    case not = "NOT"
}

/// `==` is stored as `=` and `!=` as `<>`
public enum BinaryOp: String, Hashable, Sendable {
    case add = "+"
    case subtract = "-"
    case multiply = "*"
    case divide = "/"
    case modulo = "%"
    case power = "^"
    case equal = "="
    case notEqual = "<>"
    case less = "<"
    case lessOrEqual = "<="
    case greater = ">"
    case greaterOrEqual = ">="
    case and = "AND"
    case or = "OR"

    public var isComparison: Bool {
        switch self {
        case .equal, .notEqual, .less, .lessOrEqual, .greater, .greaterOrEqual: true
        default: false
        }
    }

    public var isLogical: Bool { self == .and || self == .or }
}

public enum LodType: String, Hashable, Sendable {
    case fixed, include, exclude
}

public struct IfBranch: Hashable, Sendable {
    public var condition: Expr
    public var then: Expr
}

public struct WhenBranch: Hashable, Sendable {
    public var value: Expr
    public var then: Expr
}

/// What a node is. Names are `JSString`, so `é` and `e` + a combining accent stay different, as
/// they are in the web code.
public indirect enum ExprKind: Hashable, Sendable {
    /// `isInteger` is true when written without a decimal point or exponent: 42 is an integer,
    /// 42.0 a float
    case number(Double, isInteger: Bool)
    case string(JSString)
    case boolean(Bool)
    case null
    /// `#2024-01-31#` or `#2024-01-31 13:45:00#`. `value` is ISO text (`2024-01-31T13:45:00`).
    case date(String, hasTime: Bool)
    /// `[Sales]`, `Sales`, or `[Orders].[Sales]` (qualifier `Orders`)
    case field(name: JSString, qualifier: JSString?)
    /// `[Parameters].[Top N]`
    case parameter(name: JSString)
    case unary(UnaryOp, Expr)
    case binary(BinaryOp, Expr, Expr)
    /// `x IN (a, b)` and `x NOT IN (a, b)`
    case inList(operand: Expr, values: [Expr], negated: Bool)
    /// `name` is upper case, since function names are case-insensitive
    case call(name: String, nameSpan: Span, args: [Expr])
    /// The IF branch first, then every ELSEIF
    case ifThen(branches: [IfBranch], else: Expr?)
    case caseWhen(subject: Expr, whens: [WhenBranch], else: Expr?)
    /// `{ FIXED [Region] : SUM([Sales]) }`. `{ SUM([Sales]) }` is a FIXED with no dimensions and
    /// `implicit` set.
    case lod(type: LodType, dims: [Expr], body: Expr, implicit: Bool)
}

/// A node of the syntax tree. `id` is unique within one parse (numbered in the order the nodes
/// were finished), so the checker can hand its per-node results back as a dictionary.
///
/// A node is immutable once the parser has built it. It is a class, not a struct, for one
/// reason: freeing a tree of `a + b + c + ...` recurses once per term, which overflows the stack
/// of a worker thread long before the formula is unreasonable. `deinit` takes such a chain apart
/// in a loop instead.
public final class Expr: Hashable, @unchecked Sendable {
    public let id: Int
    public let span: Span
    public private(set) var kind: ExprKind
    /// Height of the tree below and including this node. The parser refuses trees deeper than
    /// `maxExpressionDepth`, so no later stage can run out of stack.
    let depth: Int

    init(id: Int, span: Span, kind: ExprKind, depth: Int) {
        self.id = id
        self.span = span
        self.kind = kind
        self.depth = depth
    }

    public static func == (lhs: Expr, rhs: Expr) -> Bool { lhs === rhs }
    public func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }

    deinit {
        // Only the left side of a binary node can be deep: a chain of `a + b + c` leans left, and
        // every other shape is limited by the parser's nesting limit
        guard case .binary(_, var node, _) = kind else { return }
        kind = .null
        while isKnownUniquelyReferenced(&node), case .binary(_, let next, _) = node.kind {
            node.kind = .null
            node = next
        }
    }

    public var from: Int { span.from }
    public var to: Int { span.to }

    /// The direct children of a node, in source order
    public var children: [Expr] {
        switch kind {
        case .unary(_, let operand): [operand]
        case .binary(_, let left, let right): [left, right]
        case .inList(let operand, let values, _): [operand] + values
        case .call(_, _, let args): args
        case .ifThen(let branches, let elseExpr):
            branches.flatMap { [$0.condition, $0.then] } + (elseExpr.map { [$0] } ?? [])
        case .caseWhen(let subject, let whens, let elseExpr):
            [subject] + whens.flatMap { [$0.value, $0.then] } + (elseExpr.map { [$0] } ?? [])
        case .lod(_, let dims, let body, _): dims + [body]
        case .number, .string, .boolean, .null, .date, .field, .parameter: []
        }
    }
}

/// The deepest tree the parser accepts. A formula's tree is as deep as its longest chain of
/// `a + b + c ...`, which is half the characters at most, so every formula up to about 11,000
/// characters is accepted. Parsing, checking and printing run on a stack that fits it (see
/// `onLargeStack`); a consumer that recurses over the tree on a worker thread should do the
/// same, or walk a chain of the same operator in a loop.
public let maxExpressionDepth = 5_500
