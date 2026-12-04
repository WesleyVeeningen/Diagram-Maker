// Pratt parser for the calc language (grammar: docs/recon/calculations.md §1.2).
//
// Precedence, loosest to tightest: OR, AND, NOT, comparisons and IN, + -, * / %, ^, unary minus.
// Unary minus binds tighter than ^, so -2^2 = (-2)^2 = 4, and ^ is left-associative, both as in
// the recon grammar. Comparisons don't chain: a < b < c is an error.
import type {
    BinaryOp,
    ComparisonOp,
    Diagnostic,
    Expr,
    FieldRef,
    LodExpr,
    ParameterRef,
    Span,
} from './ast.ts';
import { CalcSyntaxError, tokenize, type Token } from './lexer.ts';

export interface ParseResult {
    ast?: Expr;
    diagnostics: Diagnostic[];
}

// Binding powers for infix operators. Left-associative operators parse their right side
// one step tighter.
const OR_POWER = 10;
const AND_POWER = 20;
const NOT_POWER = 30;
const COMPARISON_POWER = 40;
const ADDITIVE_POWER = 50;
const MULTIPLICATIVE_POWER = 60;
const POWER_POWER = 70;
const UNARY_MINUS_POWER = 80;

const COMPARISONS: Record<string, ComparisonOp> = {
    '=': '=',
    '==': '=',
    '!=': '<>',
    '<>': '<>',
    '<': '<',
    '<=': '<=',
    '>': '>',
    '>=': '>=',
};

// "[Parameters].[X]" is how a calc reads a parameter
const PARAMETERS_QUALIFIER = 'parameters';

// The ISO forms we accept between # signs
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

export function parse(source: string): ParseResult {
    try {
        const parser = new Parser(source, tokenize(source));
        return { ast: parser.parseCalculation(), diagnostics: [] };
    } catch (error) {
        if (error instanceof CalcSyntaxError) {
            return {
                diagnostics: [
                    {
                        severity: 'error',
                        message: error.message,
                        from: error.from,
                        to: error.to,
                    },
                ],
            };
        }
        throw error;
    }
}

// How a token is named in error messages
function describe(token: Token): string {
    if (token.type === 'end') return 'the end of the calculation';
    return `'${token.text}'`;
}

function isComparison(token: Token) {
    return token.type === 'operator' && token.value in COMPARISONS;
}

// Turns the text between # signs into ISO text, or undefined when it isn't a real date
function parseDate(text: string): { value: string; hasTime: boolean } | undefined {
    const match = DATE_PATTERN.exec(text);
    if (!match) return undefined;
    const [, year, month, day, hour, minute, second] = match;

    // Reject 2023-02-30 and friends by round-tripping through Date
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (
        date.getUTCFullYear() !== Number(year) ||
        date.getUTCMonth() !== Number(month) - 1 ||
        date.getUTCDate() !== Number(day)
    ) {
        return undefined;
    }
    if (hour === undefined) return { value: `${year}-${month}-${day}`, hasTime: false };

    const seconds = second ?? '00';
    if (Number(hour) > 23 || Number(minute) > 59 || Number(seconds) > 59) return undefined;
    return { value: `${year}-${month}-${day}T${hour}:${minute}:${seconds}`, hasTime: true };
}

class Parser {
    private source: string;
    private tokens: Token[];
    private index = 0;

    constructor(source: string, tokens: Token[]) {
        this.source = source;
        this.tokens = tokens;
    }

    parseCalculation(): Expr {
        if (this.peek().type === 'end') {
            throw new CalcSyntaxError('The calculation is empty.', 0, this.source.length);
        }
        const expr = this.parseExpression(0);
        const next = this.peek();
        if (next.type !== 'end') {
            this.fail(
                `Expected an operator or the end of the calculation, found ${describe(next)}.`,
                next,
            );
        }
        return expr;
    }

    // --- Token helpers ---

    private peek(offset = 0): Token {
        return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)];
    }

    private advance(): Token {
        const token = this.peek();
        if (token.type !== 'end') this.index++;
        return token;
    }

    private isKeyword(keyword: string, token = this.peek()) {
        return token.type === 'keyword' && token.value === keyword;
    }

    private isPunctuation(char: string, token = this.peek()) {
        return token.type === 'punctuation' && token.value === char;
    }

    private fail(message: string, span: Span): never {
        throw new CalcSyntaxError(message, span.from, span.to);
    }

    private expectKeyword(keyword: string, message: string): Token {
        const token = this.peek();
        if (!this.isKeyword(keyword)) this.fail(`${message}, found ${describe(token)}.`, token);
        return this.advance();
    }

    private expectPunctuation(char: string, message: string): Token {
        const token = this.peek();
        if (!this.isPunctuation(char)) this.fail(`${message}, found ${describe(token)}.`, token);
        return this.advance();
    }

    // --- Expressions ---

    private parseExpression(minPower: number): Expr {
        let left = this.parsePrefix();
        // Set when `left` is a comparison built in this loop, to stop a < b < c
        let leftIsComparison = false;

        while (true) {
            const token = this.peek();

            if (token.type === 'keyword' && (token.value === 'OR' || token.value === 'AND')) {
                const power = token.value === 'OR' ? OR_POWER : AND_POWER;
                if (power < minPower) break;
                this.advance();
                const right = this.parseExpression(power + 1);
                left = this.binary(token.value, left, right);
                leftIsComparison = false;
                continue;
            }

            // Comparisons, IN and NOT IN share one level
            const isIn =
                this.isKeyword('IN') ||
                (this.isKeyword('NOT') && this.isKeyword('IN', this.peek(1)));
            if (isComparison(token) || isIn || this.isKeyword('NOT')) {
                if (COMPARISON_POWER < minPower) break;
                if (this.isKeyword('NOT') && !isIn) {
                    this.fail(
                        `Expected IN after NOT, found ${describe(this.peek(1))}.`,
                        this.peek(1),
                    );
                }
                if (leftIsComparison) {
                    this.fail(
                        "Comparisons can't be chained. Join them with AND, like a < b AND b < c.",
                        token,
                    );
                }
                left = isIn ? this.parseIn(left) : this.parseComparison(left);
                leftIsComparison = true;
                continue;
            }

            if (token.type === 'operator') {
                const power = this.arithmeticPower(token.value);
                if (power === undefined || power < minPower) break;
                this.advance();
                const right = this.parseExpression(power + 1);
                left = this.binary(token.value as BinaryOp, left, right);
                leftIsComparison = false;
                continue;
            }

            break;
        }

        return left;
    }

    private arithmeticPower(op: string): number | undefined {
        if (op === '+' || op === '-') return ADDITIVE_POWER;
        if (op === '*' || op === '/' || op === '%') return MULTIPLICATIVE_POWER;
        if (op === '^') return POWER_POWER;
        return undefined;
    }

    private binary(op: BinaryOp, left: Expr, right: Expr): Expr {
        return { kind: 'binary', op, left, right, from: left.from, to: right.to };
    }

    private parseComparison(left: Expr): Expr {
        const token = this.advance();
        const right = this.parseExpression(COMPARISON_POWER + 1);
        return this.binary(COMPARISONS[token.value], left, right);
    }

    // x IN (a, b, c) and x NOT IN (a, b, c)
    private parseIn(operand: Expr): Expr {
        const negated = this.isKeyword('NOT');
        if (negated) this.advance();
        this.advance();

        this.expectPunctuation('(', 'Expected ( after IN');
        const values = [this.parseExpression(0)];
        while (this.isPunctuation(',')) {
            this.advance();
            values.push(this.parseExpression(0));
        }
        const close = this.expectPunctuation(')', 'Expected , or ) in the IN list');
        return { kind: 'in', operand, values, negated, from: operand.from, to: close.to };
    }

    private parsePrefix(): Expr {
        const token = this.peek();

        switch (token.type) {
            case 'number': {
                this.advance();
                const isInteger = /^\d+$/.test(token.text);
                return {
                    kind: 'number',
                    value: Number(token.text),
                    isInteger,
                    from: token.from,
                    to: token.to,
                };
            }
            case 'string':
                this.advance();
                return { kind: 'string', value: token.value, from: token.from, to: token.to };
            case 'date': {
                this.advance();
                const date = parseDate(token.value);
                if (!date) {
                    this.fail(
                        `Invalid date ${token.text}. Write dates as #YYYY-MM-DD# or #YYYY-MM-DD HH:MM:SS#.`,
                        token,
                    );
                }
                return { kind: 'date', ...date, from: token.from, to: token.to };
            }
            case 'field':
                return this.parseFieldRef();
            case 'identifier':
                // A name followed by ( is a function call, otherwise a field without brackets
                if (this.isPunctuation('(', this.peek(1))) return this.parseCall();
                this.advance();
                return { kind: 'field', name: token.text, from: token.from, to: token.to };
            case 'keyword':
                return this.parseKeywordPrefix(token);
            case 'operator':
                if (token.value === '-') {
                    this.advance();
                    const operand = this.parseExpression(UNARY_MINUS_POWER);
                    return { kind: 'unary', op: '-', operand, from: token.from, to: operand.to };
                }
                break;
            case 'punctuation':
                if (token.value === '(') {
                    this.advance();
                    const inner = this.parseExpression(0);
                    this.expectPunctuation(')', 'Expected ) to close (');
                    return inner;
                }
                if (token.value === '{') return this.parseLod();
                break;
        }

        this.fail(`Expected an expression, found ${describe(token)}.`, token);
    }

    private parseKeywordPrefix(token: Token): Expr {
        switch (token.value) {
            case 'TRUE':
            case 'FALSE':
                this.advance();
                return {
                    kind: 'boolean',
                    value: token.value === 'TRUE',
                    from: token.from,
                    to: token.to,
                };
            case 'NULL':
                this.advance();
                return { kind: 'null', from: token.from, to: token.to };
            case 'NOT': {
                this.advance();
                const operand = this.parseExpression(NOT_POWER + 1);
                return { kind: 'unary', op: 'NOT', operand, from: token.from, to: operand.to };
            }
            case 'IF':
                return this.parseIf();
            case 'CASE':
                return this.parseCase();
        }
        this.fail(`Expected an expression, found ${describe(token)}.`, token);
    }

    // [Field], [Source].[Field] or [Parameters].[Name]
    private parseFieldRef(): FieldRef | ParameterRef {
        const first = this.advance();
        if (!this.isPunctuation('.')) {
            return { kind: 'field', name: first.value, from: first.from, to: first.to };
        }

        this.advance();
        const second = this.peek();
        if (second.type !== 'field') {
            this.fail(`Expected a [field] after '.', found ${describe(second)}.`, second);
        }
        this.advance();
        if (first.value.toLowerCase() === PARAMETERS_QUALIFIER) {
            return { kind: 'parameter', name: second.value, from: first.from, to: second.to };
        }
        return {
            kind: 'field',
            name: second.value,
            qualifier: first.value,
            from: first.from,
            to: second.to,
        };
    }

    private parseCall(): Expr {
        const nameToken = this.advance();
        this.advance();
        const args: Expr[] = [];

        if (!this.isPunctuation(')')) {
            args.push(this.parseExpression(0));
            while (this.isPunctuation(',')) {
                this.advance();
                args.push(this.parseExpression(0));
            }
        }
        const close = this.expectPunctuation(
            ')',
            `Expected , or ) in the arguments of ${nameToken.text.toUpperCase()}`,
        );
        return {
            kind: 'call',
            name: nameToken.text.toUpperCase(),
            nameSpan: { from: nameToken.from, to: nameToken.to },
            args,
            from: nameToken.from,
            to: close.to,
        };
    }

    // IF c THEN a [ELSEIF c THEN b]... [ELSE d] END
    private parseIf(): Expr {
        const start = this.advance();
        const branches: { condition: Expr; then: Expr }[] = [];

        const condition = this.parseExpression(0);
        this.expectKeyword('THEN', 'Expected THEN after the IF condition');
        branches.push({ condition, then: this.parseExpression(0) });

        while (this.isKeyword('ELSEIF')) {
            this.advance();
            const elseIfCondition = this.parseExpression(0);
            this.expectKeyword('THEN', 'Expected THEN after the ELSEIF condition');
            branches.push({ condition: elseIfCondition, then: this.parseExpression(0) });
        }

        let elseExpr: Expr | undefined;
        if (this.isKeyword('ELSE')) {
            this.advance();
            elseExpr = this.parseExpression(0);
        }

        const end = this.expectKeyword('END', 'Expected ELSEIF, ELSE or END to close IF');
        return { kind: 'if', branches, else: elseExpr, from: start.from, to: end.to };
    }

    // CASE x WHEN v THEN a [WHEN v THEN b]... [ELSE c] END
    private parseCase(): Expr {
        const start = this.advance();
        const subject = this.parseExpression(0);
        const whens: { value: Expr; then: Expr }[] = [];

        if (!this.isKeyword('WHEN')) {
            this.fail(
                `Expected WHEN after the CASE value, found ${describe(this.peek())}.`,
                this.peek(),
            );
        }
        while (this.isKeyword('WHEN')) {
            this.advance();
            const value = this.parseExpression(0);
            this.expectKeyword('THEN', 'Expected THEN after the WHEN value');
            whens.push({ value, then: this.parseExpression(0) });
        }

        let elseExpr: Expr | undefined;
        if (this.isKeyword('ELSE')) {
            this.advance();
            elseExpr = this.parseExpression(0);
        }

        const end = this.expectKeyword('END', 'Expected WHEN, ELSE or END to close CASE');
        return { kind: 'case', subject, whens, else: elseExpr, from: start.from, to: end.to };
    }

    // { FIXED [a], [b] : SUM(x) }, { INCLUDE ... }, { EXCLUDE ... } or { SUM(x) }
    private parseLod(): LodExpr {
        const open = this.advance();
        const keyword = this.peek();

        if (
            keyword.type === 'keyword' &&
            (keyword.value === 'FIXED' ||
                keyword.value === 'INCLUDE' ||
                keyword.value === 'EXCLUDE')
        ) {
            this.advance();
            const dims: Expr[] = [];
            if (!this.isPunctuation(':')) {
                dims.push(this.parseExpression(0));
                while (this.isPunctuation(',')) {
                    this.advance();
                    dims.push(this.parseExpression(0));
                }
            }
            this.expectPunctuation(':', `Expected , or : after the ${keyword.value} dimensions`);
            const body = this.parseExpression(0);
            const close = this.expectPunctuation(
                '}',
                'Expected } to close the level of detail expression',
            );
            return {
                kind: 'lod',
                type: keyword.value.toLowerCase() as LodExpr['type'],
                dims,
                body,
                implicit: false,
                from: open.from,
                to: close.to,
            };
        }

        // Table-scoped: { SUM([Sales]) } is a FIXED with no dimensions
        const body = this.parseExpression(0);
        const close = this.expectPunctuation(
            '}',
            'Expected } to close the level of detail expression',
        );
        return {
            kind: 'lod',
            type: 'fixed',
            dims: [],
            body,
            implicit: true,
            from: open.from,
            to: close.to,
        };
    }
}
