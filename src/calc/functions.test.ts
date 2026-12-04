import { ordersDataSource } from '../spec/index.ts';
import { checkFormula } from './checker.ts';
import { completeFunction, findFunction, functionCatalog, parseSignature } from './functions.ts';

describe('functionCatalog', () => {
    it('has unique upper-case names, each matching its signatures', () => {
        const names = functionCatalog.map((def) => def.name);
        expect(new Set(names).size).toBe(names.length);
        for (const def of functionCatalog) {
            expect(def.name).toBe(def.name.toUpperCase());
            expect(def.signatures.length).toBeGreaterThan(0);
            for (const signature of def.signatures) {
                expect(signature.label.startsWith(`${def.name}(`)).toBe(true);
            }
            expect(def.description).not.toBe('');
        }
    });

    it('covers the core functions from the recon', () => {
        const core = [
            'ABS',
            'CEILING',
            'DIV',
            'FLOOR',
            'MAX',
            'MIN',
            'POWER',
            'ROUND',
            'SQRT',
            'ZN',
            'CONTAINS',
            'ENDSWITH',
            'FIND',
            'LEFT',
            'LEN',
            'LOWER',
            'MID',
            'REPLACE',
            'RIGHT',
            'SPLIT',
            'STARTSWITH',
            'TRIM',
            'UPPER',
            'DATEADD',
            'DATEDIFF',
            'DATENAME',
            'DATEPART',
            'DATETRUNC',
            'DAY',
            'MONTH',
            'QUARTER',
            'YEAR',
            'STR',
            'INT',
            'FLOAT',
            'DATE',
            'DATETIME',
            'IIF',
            'IFNULL',
            'ISNULL',
            'SUM',
            'AVG',
            'COUNT',
            'COUNTD',
            'ATTR',
            'MEDIAN',
            'RUNNING_SUM',
            'WINDOW_SUM',
            'WINDOW_AVG',
            'LOOKUP',
            'INDEX',
            'FIRST',
            'LAST',
            'SIZE',
            'TOTAL',
            'RANK',
        ];
        expect(core.filter((name) => !findFunction(name))).toEqual([]);
    });

    // Every example must be a formula that checks cleanly, so the docs can't rot
    it.each(functionCatalog.map((def) => [def.name, def.example]))(
        '%s example checks: %s',
        (_name, example) => {
            const result = checkFormula(example, {
                fields: ordersDataSource.fields,
                parameters: [],
            });
            expect(result.diagnostics).toEqual([]);
        },
    );

    it('splits MIN and MAX into an aggregate and a row-level overload', () => {
        expect(findFunction('min')!.signatures.map((signature) => signature.level)).toEqual([
            'aggregate',
            'row',
        ]);
    });
});

describe('findFunction and completeFunction', () => {
    it('finds functions case-insensitively', () => {
        expect(findFunction('countd')?.category).toBe('aggregate');
        expect(findFunction('Nope')).toBeUndefined();
    });

    it('completes by prefix', () => {
        expect(completeFunction('running_').map((def) => def.name)).toEqual([
            'RUNNING_SUM',
            'RUNNING_AVG',
            'RUNNING_COUNT',
            'RUNNING_MIN',
            'RUNNING_MAX',
        ]);
        expect(completeFunction('dateP').map((def) => def.name)).toEqual(['DATEPARSE', 'DATEPART']);
    });
});

describe('parseSignature', () => {
    it('reads parameters, optional markers and the return type', () => {
        expect(
            parseSignature('MID(string: string, start: number, length?: number) -> string', 'row'),
        ).toEqual({
            label: 'MID(string: string, start: number, length?: number) -> string',
            params: [
                { name: 'string', type: 'string', optional: false },
                { name: 'start', type: 'number', optional: false },
                { name: 'length', type: 'number', optional: true },
            ],
            returns: 'string',
            level: 'row',
        });
        expect(parseSignature('INDEX() -> integer', 'tableCalc').params).toEqual([]);
    });

    it.each([
        'LEFT(string: string, count: number)',
        'LEFT(string: text) -> string',
        'LEFT(string: string) -> text',
        'left(string: string) -> string',
    ])('rejects %s', (label) => {
        expect(() => parseSignature(label, 'row')).toThrow();
    });
});
