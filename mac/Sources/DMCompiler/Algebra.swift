import DMSpec

// Table algebra (vizql.md §4; port of src/compiler/algebra.ts). A shelf always has the shape
//
//   headers (discrete, nested or crossed)  ×  axis slots (continuous, concatenated)
//
// and a dual axis turns two neighbouring slots into one layered slot. `compile` checks the shelf
// has that shape; this file turns it into an expression and prints it.

func shelfAlgebra(headers: [HeaderLevel], axes: [AxisSlot]) -> AlgebraExpr {
    let headerTerms: [AlgebraExpr] = headers.map {
        .field(pill: $0.pill, type: .ordinal, caption: $0.caption)
    }
    let axisTerms: [AlgebraExpr] = axes.map { slot in
        let fields: [AlgebraExpr] = slot.pills.map {
            .field(pill: $0.pill, type: .quantitative, caption: $0.caption)
        }
        return fields.count == 1 ? fields[0] : .combined(.layer, fields)
    }

    // Show Empty turns the whole shelf's nest into a cross
    let headerOp: AlgebraOperator = headers.contains { $0.join == .cross } ? .cross : .nest
    let headerExpr = combine(headerOp, headerTerms)
    let axisExpr = combine(.concat, axisTerms)

    if let headerExpr, let axisExpr { return .combined(.cross, [headerExpr, axisExpr]) }
    return headerExpr ?? axisExpr ?? .empty
}

private func combine(_ op: AlgebraOperator, _ terms: [AlgebraExpr]) -> AlgebraExpr? {
    if terms.isEmpty { return nil }
    if terms.count == 1 { return terms[0] }
    return .combined(op, terms)
}

/// Binding strength, Polaris order: cross binds tighter than nest, nest tighter than concat
private func precedence(_ expr: AlgebraExpr) -> Int {
    guard case .combined(let op, _) = expr else { return 4 }
    switch op {
    case .concat: return 1
    case .nest: return 2
    case .cross: return 3
    // `layer` is printed as a call, so it binds like a field
    case .layer: return 4
    }
}

private func symbol(_ op: AlgebraOperator) -> String {
    switch op {
    case .nest: " / "
    case .cross: " × "
    case .concat: " + "
    case .layer: ", "
    }
}

/// `"(Category / Sub-Category) × SUM(Profit)"`, `"Region × (SUM(Sales) + SUM(Profit))"`
public func formatAlgebra(_ expr: AlgebraExpr) -> String {
    switch expr {
    case .empty:
        return "∅"
    case .field(_, _, let caption):
        return caption
    case .combined(.layer, let terms):
        return "dual(\(terms.map(formatAlgebra).joined(separator: ", ")))"
    case .combined(let op, let terms):
        let parts = terms.map { term -> String in
            let text = formatAlgebra(term)
            return precedence(term) < precedence(expr) ? "(\(text))" : text
        }
        return parts.joined(separator: symbol(op))
    }
}
