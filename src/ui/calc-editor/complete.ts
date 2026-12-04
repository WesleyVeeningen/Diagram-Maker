// What the formula editor offers at the caret:
// - after an unclosed [ : field names, or parameter names after [Parameters].[
// - after a word: functions from the catalog, then fields, then keywords
// Nothing inside a string or a comment. Pure, so it is tested without a DOM.
import { completeFunction, KEYWORDS } from '../../calc/index.ts';
import type { Field, Parameter } from '../../spec/index.ts';

export interface Completion {
    kind: 'function' | 'field' | 'parameter' | 'keyword';
    label: string;
    // Text that replaces [from, to)
    insert: string;
    // Signature or field type, shown next to the label
    detail: string;
    // Function docs, shown under the list for the active item
    description?: string;
}

export interface CompletionList {
    from: number;
    to: number;
    items: Completion[];
}

const MAX_ITEMS = 40;

// Keywords worth suggesting while typing. TRUE, FALSE and NULL are short and rare.
const SUGGESTED_KEYWORDS = [...KEYWORDS].filter(
    (word) => !['TRUE', 'FALSE', 'NULL'].includes(word),
);

// [ and ] inside a field name are written as ]]
function bracketed(name: string) {
    return `[${name.replaceAll(']', ']]')}]`;
}

// Where the caret is: in code, a string or a comment. Scans from the start, so quotes and
// brackets inside comments and strings don't confuse it.
function contextAt(source: string, caret: number): 'code' | 'string' | 'comment' | 'field' {
    let state: 'code' | 'string' | 'comment' | 'field' = 'code';
    let quote = '';
    for (let i = 0; i < caret; i++) {
        const char = source[i];
        if (state === 'code') {
            if (char === "'" || char === '"') {
                state = 'string';
                quote = char;
            } else if (char === '/' && source[i + 1] === '/') {
                const end = source.indexOf('\n', i);
                if (end === -1 || end >= caret) return 'comment';
                i = end;
            } else if (char === '/' && source[i + 1] === '*') {
                const end = source.indexOf('*/', i + 2);
                if (end === -1 || end + 2 > caret) return 'comment';
                i = end + 1;
            } else if (char === '[') {
                state = 'field';
            }
        } else if (state === 'string') {
            if (char === quote) {
                if (source[i + 1] === quote && i + 1 < caret) i++;
                else state = 'code';
            }
        } else if (char === ']') {
            if (source[i + 1] === ']' && i + 1 < caret) i++;
            else state = 'code';
        }
    }
    return state;
}

// Prefix matches first, then matches anywhere in the name, each group in its own order
function rank<T>(items: T[], name: (item: T) => string, typed: string): T[] {
    const lower = typed.toLowerCase();
    const starts = items.filter((item) => name(item).toLowerCase().startsWith(lower));
    const contains = items.filter(
        (item) => !starts.includes(item) && name(item).toLowerCase().includes(lower),
    );
    return [...starts, ...contains];
}

function fieldItems(fields: Field[], typed: string, selfId?: string): Completion[] {
    const visible = fields.filter((field) => !field.hidden && field.id !== selfId);
    return rank(visible, (field) => field.name, typed).map((field) => ({
        kind: 'field',
        label: field.name,
        insert: bracketed(field.name),
        detail: field.source === 'calc' ? `calc · ${field.dataType}` : field.dataType,
    }));
}

export interface CompletionEnv {
    fields: Field[];
    parameters: Parameter[];
    // The calc being edited, which can't refer to itself
    fieldId?: string;
}

export function completionsAt(
    source: string,
    caret: number,
    env: CompletionEnv,
): CompletionList | null {
    const context = contextAt(source, caret);
    if (context === 'string' || context === 'comment') return null;
    const before = source.slice(0, caret);

    if (context === 'field') {
        const open = before.lastIndexOf('[');
        const typed = before.slice(open + 1).replaceAll(']]', ']');
        // A ] right after the caret is replaced too, so accepting doesn't leave "]]"
        const to = source[caret] === ']' && source[caret + 1] !== ']' ? caret + 1 : caret;
        const afterParameters = /\[Parameters\]\.$/i.test(before.slice(0, open));
        const items: Completion[] = afterParameters
            ? rank(env.parameters, (p) => p.name, typed).map((parameter) => ({
                  kind: 'parameter',
                  label: parameter.name,
                  insert: bracketed(parameter.name),
                  detail: `parameter · ${parameter.dataType}`,
              }))
            : fieldItems(env.fields, typed, env.fieldId);
        if (
            !afterParameters &&
            env.parameters.length > 0 &&
            'parameters'.startsWith(typed.toLowerCase())
        ) {
            items.push({
                kind: 'parameter',
                label: 'Parameters',
                insert: '[Parameters].[',
                detail: 'parameters',
            });
        }
        return items.length > 0 ? { from: open, to, items: items.slice(0, MAX_ITEMS) } : null;
    }

    // A word being typed, not a number and not the end of a date literal
    const word = /(?<![\w.#])[A-Za-z_]\w*$/.exec(before);
    if (!word) return null;
    const typed = word[0];
    const from = caret - typed.length;
    const upper = typed.toUpperCase();

    const functions: Completion[] = completeFunction(typed).map((def) => ({
        kind: 'function',
        label: def.name,
        insert: `${def.name}(`,
        detail: def.signatures.map((signature) => signature.label).join('  '),
        description: def.description,
    }));
    const fields = fieldItems(env.fields, typed, env.fieldId).filter((item) =>
        item.label.toLowerCase().startsWith(typed.toLowerCase()),
    );
    const keywords: Completion[] = SUGGESTED_KEYWORDS.filter(
        (keyword) => keyword.startsWith(upper) && keyword !== upper,
    ).map((keyword) => ({ kind: 'keyword', label: keyword, insert: keyword, detail: 'keyword' }));

    const items = [...functions, ...fields, ...keywords];
    return items.length > 0 ? { from, to: caret, items: items.slice(0, MAX_ITEMS) } : null;
}

// The formula after accepting a completion, and where the caret goes
export function applyCompletion(
    source: string,
    list: CompletionList,
    item: Completion,
): { text: string; caret: number } {
    // Don't add a second ( when one is already there; step over it instead
    const reuseParen = item.insert.endsWith('(') && source[list.to] === '(';
    const insert = reuseParen ? item.insert.slice(0, -1) : item.insert;
    const text = source.slice(0, list.from) + insert + source.slice(list.to);
    return { text, caret: list.from + insert.length + (reuseParen ? 1 : 0) };
}
