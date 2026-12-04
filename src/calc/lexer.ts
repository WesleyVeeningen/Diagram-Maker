// Turns formula text into tokens. Rules from docs/recon/calculations.md §1.1:
// case-insensitive keywords, [field] names with ]] as an escaped ], strings in ' or " with a
// doubled quote as escape, #date# literals, and // line and /* block */ comments.
import type { Span } from './ast.ts';

export type TokenType =
    | 'number'
    | 'string'
    | 'field'
    | 'date'
    | 'identifier'
    | 'keyword'
    | 'operator'
    | 'punctuation'
    | 'end';

export interface Token extends Span {
    type: TokenType;
    // The source text of the token
    text: string;
    // Unescaped value: the string contents, the field name, the date text,
    // or the upper-case keyword
    value: string;
}

export const KEYWORDS = new Set([
    'IF',
    'THEN',
    'ELSEIF',
    'ELSE',
    'END',
    'CASE',
    'WHEN',
    'AND',
    'OR',
    'NOT',
    'IN',
    'TRUE',
    'FALSE',
    'NULL',
    'FIXED',
    'INCLUDE',
    'EXCLUDE',
]);

// Longest first, so "<=" wins over "<"
const OPERATORS = ['==', '!=', '<>', '<=', '>=', '+', '-', '*', '/', '%', '^', '=', '<', '>'];
const PUNCTUATION = ['(', ')', '{', '}', ',', ':', '.'];

// A lexing or parsing error. parse() turns it into a Diagnostic.
export class CalcSyntaxError extends Error {
    from: number;
    to: number;

    constructor(message: string, from: number, to: number) {
        super(message);
        this.name = 'CalcSyntaxError';
        this.from = from;
        this.to = to;
    }
}

function isDigit(char: string | undefined) {
    return char !== undefined && char >= '0' && char <= '9';
}

function isIdentifierStart(char: string | undefined) {
    return char !== undefined && /[A-Za-z_]/.test(char);
}

function isIdentifierPart(char: string | undefined) {
    return char !== undefined && /[A-Za-z0-9_]/.test(char);
}

export function tokenize(source: string): Token[] {
    const tokens: Token[] = [];
    let pos = 0;

    const push = (type: TokenType, from: number, value: string) => {
        tokens.push({ type, from, to: pos, text: source.slice(from, pos), value });
    };

    while (pos < source.length) {
        const char = source[pos];
        const start = pos;

        // Whitespace, newlines included, is never significant
        if (/\s/.test(char)) {
            pos++;
            continue;
        }

        // Line comment
        if (source.startsWith('//', pos)) {
            while (pos < source.length && source[pos] !== '\n') pos++;
            continue;
        }

        // Block comment
        if (source.startsWith('/*', pos)) {
            const close = source.indexOf('*/', pos + 2);
            if (close === -1) {
                throw new CalcSyntaxError(
                    'Unterminated comment. Add a closing */.',
                    start,
                    source.length,
                );
            }
            pos = close + 2;
            continue;
        }

        // Number: 42, 3.14, .5, 1e3, 2.5E-2
        if (isDigit(char) || (char === '.' && isDigit(source[pos + 1]))) {
            while (isDigit(source[pos])) pos++;
            if (source[pos] === '.') {
                pos++;
                while (isDigit(source[pos])) pos++;
            }
            if (/[eE]/.test(source[pos] ?? '')) {
                const signed = /[+-]/.test(source[pos + 1] ?? '');
                const digitAt = pos + (signed ? 2 : 1);
                if (isDigit(source[digitAt])) {
                    pos = digitAt;
                    while (isDigit(source[pos])) pos++;
                }
            }
            push('number', start, source.slice(start, pos));
            continue;
        }

        // String in single or double quotes. A doubled quote is one quote: 'it''s'
        if (char === "'" || char === '"') {
            let value = '';
            pos++;
            while (true) {
                if (pos >= source.length) {
                    throw new CalcSyntaxError(
                        `Unterminated string. Add a closing ${char}.`,
                        start,
                        source.length,
                    );
                }
                if (source[pos] === char) {
                    if (source[pos + 1] === char) {
                        value += char;
                        pos += 2;
                        continue;
                    }
                    pos++;
                    break;
                }
                value += source[pos];
                pos++;
            }
            push('string', start, value);
            continue;
        }

        // Field name in brackets. ]] is an escaped ]
        if (char === '[') {
            let value = '';
            pos++;
            while (true) {
                if (pos >= source.length) {
                    throw new CalcSyntaxError(
                        'Unterminated field name. Add a closing ].',
                        start,
                        source.length,
                    );
                }
                if (source[pos] === ']') {
                    if (source[pos + 1] === ']') {
                        value += ']';
                        pos += 2;
                        continue;
                    }
                    pos++;
                    break;
                }
                value += source[pos];
                pos++;
            }
            push('field', start, value);
            continue;
        }

        // Date literal: #2024-01-31#
        if (char === '#') {
            const close = source.indexOf('#', pos + 1);
            if (close === -1) {
                throw new CalcSyntaxError(
                    'Unterminated date. Add a closing #.',
                    start,
                    source.length,
                );
            }
            pos = close + 1;
            push('date', start, source.slice(start + 1, close).trim());
            continue;
        }

        // Keyword or identifier (function name, or a field name without brackets)
        if (isIdentifierStart(char)) {
            while (isIdentifierPart(source[pos])) pos++;
            const word = source.slice(start, pos);
            const upper = word.toUpperCase();
            if (KEYWORDS.has(upper)) push('keyword', start, upper);
            else push('identifier', start, word);
            continue;
        }

        const operator = OPERATORS.find((op) => source.startsWith(op, pos));
        if (operator) {
            pos += operator.length;
            push('operator', start, operator);
            continue;
        }

        if (PUNCTUATION.includes(char)) {
            pos++;
            push('punctuation', start, char);
            continue;
        }

        throw new CalcSyntaxError(`Unexpected character '${char}'.`, start, start + 1);
    }

    tokens.push({ type: 'end', from: source.length, to: source.length, text: '', value: '' });
    return tokens;
}
