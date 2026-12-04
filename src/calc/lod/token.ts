// Every LOD expression compiles to a column name made from what it computes, like
// "$lod_0f3a…" for a FIXED and "$vlod_9c21…" for an INCLUDE or EXCLUDE. The same expression
// gets the same name wherever it is written, so the compiler can join the column in once
// and every calc that reads it agrees (plan.ts).
//
// This file is imported by the calc SQL compiler (toSql.ts), so it only imports types from
// it, never code.
import type { LodExpr } from '../ast.ts';
import type { NodeTranslator } from '../sql/toSql.ts';
import { quoteId } from '../sql/quote.ts';

const FIXED_PREFIX = '$lod_';
const VIEW_PREFIX = '$vlod_';

// "$lod_<key>" and "$vlod_<key>" without their quotes. The key is lower-case hex.
const fixedPattern = /^\$lod_([0-9a-f]+)$/;
const viewPattern = /^\$vlod_[0-9a-f]+$/;

export function lodToken(expr: LodExpr, translator: NodeTranslator): string {
    const dims = expr.dims.map((dim) => translator.visit(dim));
    const body = translator.visit(expr.body);
    const key = hash([expr.type, ...dims, body].join('\u0001'));
    return quoteId(`${expr.type === 'fixed' ? FIXED_PREFIX : VIEW_PREFIX}${key}`);
}

// The keys of the FIXED columns some SQL reads, in order of first use
export function fixedKeysIn(sql: string): string[] {
    const keys = new Set<string>();
    for (const name of quotedNames(sql)) {
        const match = fixedPattern.exec(name);
        if (match) keys.add(match[1]);
    }
    return [...keys];
}

export function readsViewLod(sql: string): boolean {
    return quotedNames(sql).some((name) => viewPattern.test(name));
}

// Every double-quoted identifier in some SQL, skipping string literals, so text a user typed
// ('"$lod_…"') never reads as a column
function quotedNames(sql: string): string[] {
    const names: string[] = [];
    let i = 0;
    while (i < sql.length) {
        const quote = sql[i];
        if (quote !== '"' && quote !== "'") {
            i++;
            continue;
        }
        // Up to the closing quote; a doubled quote is an escaped one
        let text = '';
        i++;
        while (i < sql.length) {
            if (sql[i] === quote) {
                if (sql[i + 1] !== quote) break;
                i++;
            }
            text += sql[i++];
        }
        i++;
        if (quote === '"') names.push(text);
    }
    return names;
}

// The FIXED column for a key, and the names of its CTE and join columns
export function fixedNames(key: string) {
    return {
        cte: `lod_${key}`,
        value: quoteId(`${FIXED_PREFIX}${key}`),
        dim: (index: number) => quoteId(`${FIXED_PREFIX}${key}$${index}`),
    };
}

// Two 32-bit FNV-1a hashes with different seeds, as 16 hex digits. Not for security: it
// only has to tell apart the handful of LODs in one workbook.
function hash(text: string): string {
    let a = 0x811c9dc5;
    let b = 0x050c5d1f;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        a = Math.imul(a ^ code, 0x01000193);
        b = Math.imul(b ^ code, 0x01000193);
    }
    const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
    return hex(a) + hex(b);
}
