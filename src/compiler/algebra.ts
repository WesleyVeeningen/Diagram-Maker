// Table algebra (vizql.md §4). A shelf always has the shape
//
//   headers (discrete, nested or crossed)  ×  axis slots (continuous, concatenated)
//
// and a dual axis turns two neighbouring slots into one layered slot. compile() checks the
// shelf has that shape; this file turns it into an expression and prints it.
import type { AlgebraExpr, AxisSlot, HeaderLevel } from './types.ts';

export function shelfAlgebra(headers: HeaderLevel[], axes: AxisSlot[]): AlgebraExpr {
    const headerTerms: AlgebraExpr[] = headers.map((level) => ({
        op: 'field',
        pill: level.pill,
        type: 'O',
        caption: level.caption,
    }));
    const axisTerms: AlgebraExpr[] = axes.map((slot) => {
        const fields: AlgebraExpr[] = slot.pills.map((axisPill) => ({
            op: 'field',
            pill: axisPill.pill,
            type: 'Q',
            caption: axisPill.caption,
        }));
        return fields.length === 1 ? fields[0] : { op: 'layer', terms: fields };
    });

    // Show Empty turns the whole shelf's nest into a cross
    const headerOp = headers.some((level) => level.join === 'cross') ? 'cross' : 'nest';
    const headerExpr = combine(headerOp, headerTerms);
    const axisExpr = combine('concat', axisTerms);

    if (headerExpr && axisExpr) return { op: 'cross', terms: [headerExpr, axisExpr] };
    return headerExpr ?? axisExpr ?? { op: 'empty' };
}

function combine(op: 'nest' | 'cross' | 'concat', terms: AlgebraExpr[]) {
    if (terms.length === 0) return undefined;
    if (terms.length === 1) return terms[0];
    return { op, terms } satisfies AlgebraExpr;
}

// Binding strength, Polaris order: cross binds tighter than nest, nest tighter than concat
function precedence(expr: AlgebraExpr): number {
    switch (expr.op) {
        case 'concat':
            return 1;
        case 'nest':
            return 2;
        case 'cross':
            return 3;
        default:
            return 4;
    }
}

const symbols = { nest: ' / ', cross: ' × ', concat: ' + ' };

// "(Category / Sub-Category) × SUM(Profit)", "Region × (SUM(Sales) + SUM(Profit))"
export function formatAlgebra(expr: AlgebraExpr): string {
    switch (expr.op) {
        case 'empty':
            return '∅';
        case 'field':
            return expr.caption;
        case 'layer':
            return `dual(${expr.terms.map(formatAlgebra).join(', ')})`;
        default: {
            const parts = expr.terms.map((term) => {
                const text = formatAlgebra(term);
                return precedence(term) < precedence(expr) ? `(${text})` : text;
            });
            return parts.join(symbols[expr.op]);
        }
    }
}
