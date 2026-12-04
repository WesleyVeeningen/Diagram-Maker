// Syntax highlighting for the formula editor. Uses the calc lexer, so the colours always
// agree with what the parser sees. A formula is mostly half-typed while it is being edited,
// so a lexing error doesn't stop the highlighting: everything before it is coloured, the
// rest stays plain.
import { CalcSyntaxError, tokenize, type Token } from '../../calc/index.ts';
import type { Diagnostic } from '../../calc/index.ts';

export type SegmentKind =
    | 'plain'
    | 'comment'
    | 'number'
    | 'string'
    | 'date'
    | 'field'
    | 'parameter'
    | 'function'
    | 'keyword'
    | 'operator'
    | 'punctuation';

export interface Segment {
    from: number;
    to: number;
    kind: SegmentKind;
    // Part of an error's span (wavy underline)
    error: boolean;
}

// Tokens up to the first lexing error
function tolerantTokens(source: string): Token[] {
    try {
        return tokenize(source);
    } catch (error) {
        if (!(error instanceof CalcSyntaxError)) throw error;
        try {
            return tokenize(source.slice(0, error.from));
        } catch {
            return [];
        }
    }
}

function tokenKind(tokens: Token[], index: number): SegmentKind {
    const token = tokens[index];
    switch (token.type) {
        case 'number':
        case 'string':
        case 'date':
        case 'keyword':
        case 'operator':
        case 'punctuation':
            return token.type;
        case 'field': {
            // [Parameters].[Name]: both halves are a parameter reference
            const next = tokens[index + 1];
            const previous = tokens[index - 1];
            if (token.value === 'Parameters' && next?.text === '.') return 'parameter';
            if (previous?.text === '.' && tokens[index - 2]?.value === 'Parameters') {
                return 'parameter';
            }
            return 'field';
        }
        case 'identifier':
            // A name followed by ( is a call; a bare name is a field reference
            return tokens[index + 1]?.text === '(' ? 'function' : 'field';
        default:
            return 'plain';
    }
}

// The formula cut into coloured pieces that cover every character, split again wherever an
// error span starts or ends
export function highlight(source: string, diagnostics: Diagnostic[] = []): Segment[] {
    const pieces: { from: number; to: number; kind: SegmentKind }[] = [];
    let at = 0;
    const tokens = tolerantTokens(source).filter((token) => token.type !== 'end');
    tokens.forEach((token, index) => {
        if (token.from > at) {
            const gap = source.slice(at, token.from);
            pieces.push({
                from: at,
                to: token.from,
                kind: /\/[/*]/.test(gap) ? 'comment' : 'plain',
            });
        }
        // A parameter reference includes the dot between its halves
        let kind = tokenKind(tokens, index);
        if (token.text === '.' && tokenKind(tokens, index - 1) === 'parameter') kind = 'parameter';
        pieces.push({ from: token.from, to: token.to, kind });
        at = token.to;
    });
    if (at < source.length) {
        const rest = source.slice(at);
        pieces.push({
            from: at,
            to: source.length,
            kind: /^\s*\/[/*]/.test(rest) ? 'comment' : 'plain',
        });
    }

    const errors = diagnostics.filter((d) => d.severity === 'error' && d.to > d.from);
    const cuts = new Set<number>();
    for (const error of errors) cuts.add(error.from).add(error.to);

    const segments: Segment[] = [];
    for (const piece of pieces) {
        const inside = [...cuts]
            .filter((cut) => cut > piece.from && cut < piece.to)
            .sort((a, b) => a - b);
        const bounds = [piece.from, ...inside, piece.to];
        for (let i = 0; i < bounds.length - 1; i++) {
            const from = bounds[i];
            const to = bounds[i + 1];
            const error = errors.some((d) => d.from < to && d.to > from);
            segments.push({ from, to, kind: piece.kind, error });
        }
    }
    return segments;
}
