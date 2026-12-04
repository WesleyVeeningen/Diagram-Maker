import { CalcSyntaxError, tokenize } from './lexer.ts';

// Type and value of every token except the closing 'end'
const lex = (source: string) =>
    tokenize(source)
        .filter((token) => token.type !== 'end')
        .map((token) => [token.type, token.value]);

// The error tokenize() throws, as message and span
function lexError(source: string) {
    try {
        tokenize(source);
    } catch (error) {
        if (error instanceof CalcSyntaxError) {
            return { message: error.message, from: error.from, to: error.to };
        }
        throw error;
    }
    throw new Error(`Expected a lexing error for: ${source}`);
}

describe('tokenize', () => {
    it('reads numbers in every form', () => {
        expect(lex('42 3.14 .5 1e3 2.5E-2 7.')).toEqual([
            ['number', '42'],
            ['number', '3.14'],
            ['number', '.5'],
            ['number', '1e3'],
            ['number', '2.5E-2'],
            ['number', '7.'],
        ]);
    });

    it('reads strings in both quote styles with doubled-quote escapes', () => {
        expect(lex(`'abc' "def" 'it''s' "say ""hi""" ''`)).toEqual([
            ['string', 'abc'],
            ['string', 'def'],
            ['string', "it's"],
            ['string', 'say "hi"'],
            ['string', ''],
        ]);
    });

    it('keeps the other quote and comment markers inside strings', () => {
        expect(lex(`'say "hi" // not a comment'`)).toEqual([
            ['string', 'say "hi" // not a comment'],
        ]);
    });

    it('reads field names in brackets, with ]] as an escaped ]', () => {
        expect(lex('[Sales] [Order Date] [a]]b] [Profit (ratio)]')).toEqual([
            ['field', 'Sales'],
            ['field', 'Order Date'],
            ['field', 'a]b'],
            ['field', 'Profit (ratio)'],
        ]);
    });

    it('reads keywords case-insensitively and keeps identifiers as written', () => {
        expect(lex('if Then elseIF sum Sales')).toEqual([
            ['keyword', 'IF'],
            ['keyword', 'THEN'],
            ['keyword', 'ELSEIF'],
            ['identifier', 'sum'],
            ['identifier', 'Sales'],
        ]);
    });

    it('reads operators, longest match first', () => {
        expect(lex('<= >= <> != == = < > + - * / % ^')).toEqual(
            ['<=', '>=', '<>', '!=', '==', '=', '<', '>', '+', '-', '*', '/', '%', '^'].map(
                (op) => ['operator', op],
            ),
        );
    });

    it('reads punctuation', () => {
        expect(lex('( ) { } , : .').map(([, value]) => value)).toEqual([
            '(',
            ')',
            '{',
            '}',
            ',',
            ':',
            '.',
        ]);
    });

    it('reads date literals and trims their contents', () => {
        expect(lex('#2024-01-31# # 2024-01-31 13:45:00 #')).toEqual([
            ['date', '2024-01-31'],
            ['date', '2024-01-31 13:45:00'],
        ]);
    });

    it('skips line and block comments and all whitespace', () => {
        expect(lex('1 // one\n+ /* two\nlines */ 2\t\r\n')).toEqual([
            ['number', '1'],
            ['operator', '+'],
            ['number', '2'],
        ]);
    });

    it('records the span of every token', () => {
        const tokens = tokenize('SUM( [Sales] )');
        expect(tokens.map((token) => [token.from, token.to])).toEqual([
            [0, 3],
            [3, 4],
            [5, 12],
            [13, 14],
            [14, 14],
        ]);
    });

    it.each([
        ["'abc", "Unterminated string. Add a closing '.", 0, 4],
        ['1 + "abc', 'Unterminated string. Add a closing ".', 4, 8],
        ['[Sales', 'Unterminated field name. Add a closing ].', 0, 6],
        ['1 /* open', 'Unterminated comment. Add a closing */.', 2, 9],
        ['#2024-01-01', 'Unterminated date. Add a closing #.', 0, 11],
        ['1 @ 2', "Unexpected character '@'.", 2, 3],
        ['1 ! 2', "Unexpected character '!'.", 2, 3],
    ])('rejects %s', (source, message, from, to) => {
        expect(lexError(source)).toEqual({ message, from, to });
    });
});
