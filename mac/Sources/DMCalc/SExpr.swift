import DMCore

// Prints an AST as a compact S-expression, like `(+ 1 (* 2 3))` (port of src/calc/sexpr.ts).
// Used by the tests to assert precedence and structure without spelling out spans, and handy
// when debugging.

public func toSExpr(_ expr: Expr) -> String {
    if expr.depth <= 8 { return sexpr(expr) }
    return onLargeStack { sexpr(expr) }
}

private func sexpr(_ expr: Expr) -> String {
    switch expr.kind {
    case .number(let value, let isInteger):
        return isInteger ? jsString(value) : "\(jsString(value))f"
    case .string(let value):
        return jsonQuoted(value)
    case .boolean(let value):
        return value ? "TRUE" : "FALSE"
    case .null:
        return "NULL"
    case .date(let value, _):
        return "#\(value)#"
    case .field(let name, let qualifier):
        guard let qualifier else { return "[\(name.string)]" }
        return "[\(qualifier.string)].[\(name.string)]"
    case .parameter(let name):
        return "[Parameters].[\(name.string)]"
    case .unary(let op, let operand):
        return "(\(op.rawValue) \(sexpr(operand)))"
    case .binary(let op, let left, let right):
        return "(\(op.rawValue) \(sexpr(left)) \(sexpr(right)))"
    case .inList(let operand, let values, let negated):
        let list = values.map(toSExpr).joined(separator: " ")
        return "(\(negated ? "NOT IN" : "IN") \(sexpr(operand)) \(list))"
    case .call(let name, _, let args):
        return "(\(([name] + args.map(toSExpr)).joined(separator: " ")))"
    case .ifThen(let branches, let elseExpr):
        var parts = branches.map { "\(sexpr($0.condition)) \(sexpr($0.then))" }
        if let elseExpr { parts.append("ELSE \(sexpr(elseExpr))") }
        return "(IF \(parts.joined(separator: " ")))"
    case .caseWhen(let subject, let whens, let elseExpr):
        var parts = whens.map { "\(sexpr($0.value)) \(sexpr($0.then))" }
        if let elseExpr { parts.append("ELSE \(sexpr(elseExpr))") }
        return "(CASE \(sexpr(subject)) \(parts.joined(separator: " ")))"
    case .lod(let type, let dims, let body, _):
        let dimText = dims.map(toSExpr).joined(separator: " ")
        return "{\(type.rawValue.uppercased()) (\(dimText)) \(sexpr(body))}"
    }
}

/// `JSON.stringify(string)`: quotes, backslash and control characters escaped, a lone surrogate
/// written as `\udXXX`, everything else as it is
private func jsonQuoted(_ value: JSString) -> String {
    let hex = Array("0123456789abcdef".utf8)
    func escape(_ unit: UInt16, into out: inout [UInt8]) {
        out.append(contentsOf: "\\u".utf8)
        for shift in stride(from: 12, through: 0, by: -4) {
            out.append(hex[Int(unit >> UInt16(shift)) & 0xF])
        }
    }

    var out: [UInt8] = [UInt8(ascii: "\"")]
    let units = value.units
    var index = 0
    while index < units.count {
        let unit = units[index]
        index += 1
        switch unit {
        case 0x22: out.append(contentsOf: "\\\"".utf8)
        case 0x5C: out.append(contentsOf: "\\\\".utf8)
        case 0x08: out.append(contentsOf: "\\b".utf8)
        case 0x0C: out.append(contentsOf: "\\f".utf8)
        case 0x0A: out.append(contentsOf: "\\n".utf8)
        case 0x0D: out.append(contentsOf: "\\r".utf8)
        case 0x09: out.append(contentsOf: "\\t".utf8)
        case 0x00..<0x20: escape(unit, into: &out)
        case 0x20..<0x80: out.append(UInt8(unit))
        case 0xD800...0xDBFF:
            if index < units.count, UTF16.isTrailSurrogate(units[index]) {
                out.append(
                    contentsOf: String(decoding: [unit, units[index]], as: UTF16.self).utf8)
                index += 1
            } else {
                escape(unit, into: &out)
            }
        case 0xDC00...0xDFFF: escape(unit, into: &out)
        default: out.append(contentsOf: String(decoding: [unit], as: UTF16.self).utf8)
        }
    }
    out.append(UInt8(ascii: "\""))
    return String(decoding: out, as: UTF8.self)
}
