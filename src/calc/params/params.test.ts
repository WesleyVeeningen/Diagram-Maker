// The pure parts of src/calc/params: parameter values, bin and group SQL, set SQL and
// hierarchies built by dropping fields. DuckDB runs the SQL in duckdb.test.ts.
import {
    addDataSource,
    addHierarchy,
    createWorkbook,
    ordersDataSource,
    type GroupField,
    type Parameter,
    type SetField,
} from '../../spec/index.ts';
import {
    allowedValue,
    assignMembers,
    binOf,
    binSize,
    binSql,
    combineMembers,
    controlFor,
    displayValue,
    dropOnField,
    freeFieldName,
    groupOf,
    groupSql,
    niceStep,
    parameterNameError,
    parseParameterInput,
    removeFromHierarchy,
    resolveCount,
    setCteName,
    setCteSql,
    setCtesReadBy,
    setMembershipSql,
    suggestBinSize,
    type SetEnv,
} from './index.ts';

const range: Parameter = {
    id: 'n',
    name: 'Top N',
    dataType: 'integer',
    value: 5,
    allowed: { kind: 'range', min: 1, max: 20, step: 2 },
};
const list: Parameter = {
    id: 'by',
    name: 'Break down by',
    dataType: 'string',
    value: 'region',
    allowed: {
        kind: 'list',
        values: [
            { value: 'region', alias: 'Region' },
            { value: 'category', alias: 'Category' },
        ],
    },
};

describe('parameters', () => {
    it('snaps a range value onto its steps and bounds', () => {
        expect(allowedValue(range, 6)).toEqual({ ok: true, value: 7 });
        expect(allowedValue(range, 100)).toEqual({ ok: true, value: 19 });
        expect(allowedValue(range, -3)).toEqual({ ok: true, value: 1 });
        expect(allowedValue(range, 'x')).toEqual({ ok: false, error: 'Not a integer' });
        const tenths: Parameter = {
            ...range,
            dataType: 'float',
            allowed: { kind: 'range', min: 0, max: 1, step: 0.1 },
        };
        expect(allowedValue(tenths, 0.30000000000000004)).toEqual({ ok: true, value: 0.3 });
    });

    it('only allows listed values, and shows their aliases', () => {
        expect(allowedValue(list, 'category')).toEqual({ ok: true, value: 'category' });
        expect(allowedValue(list, 'segment').ok).toBe(false);
        expect(displayValue(list)).toBe('Region');
        expect(displayValue(range)).toBe('5');
    });

    it('parses what a control typed', () => {
        expect(parseParameterInput(range, ' 12 ')).toEqual({ ok: true, value: 12 });
        expect(parseParameterInput(range, '1.5').ok).toBe(false);
        expect(parseParameterInput({ ...range, dataType: 'boolean' }, 'TRUE')).toEqual({
            ok: true,
            value: true,
        });
        expect(parseParameterInput({ ...range, dataType: 'date' }, '2024-02-29')).toEqual({
            ok: true,
            value: '2024-02-29',
        });
        expect(parseParameterInput({ ...range, dataType: 'date' }, '29/02/2024').ok).toBe(false);
    });

    it('picks a control per parameter', () => {
        expect(controlFor(range)).toBe('slider');
        expect(controlFor(list)).toBe('list');
        expect(controlFor({ ...range, dataType: 'boolean', allowed: { kind: 'all' } })).toBe(
            'toggle',
        );
        expect(controlFor({ ...range, allowed: { kind: 'all' } })).toBe('input');
    });

    it('resolves N from a parameter, rounded down', () => {
        expect(resolveCount({ parameter: 'n' }, [{ ...range, value: 4.9 }])).toEqual({
            ok: true,
            value: 4,
        });
        expect(resolveCount({ parameter: 'gone' }, []).ok).toBe(false);
        expect(resolveCount({ parameter: 'by' }, [list])).toEqual({
            ok: false,
            error: 'Parameter "Break down by" doesn\'t hold a number',
        });
    });

    it('checks names', () => {
        expect(parameterNameError([range], 'top n')).toBe(
            'A parameter called “top n” already exists',
        );
        expect(parameterNameError([range], 'top n', 'n')).toBeUndefined();
        expect(parameterNameError([], ' ')).toBe('Give the parameter a name');
        expect(parameterNameError([], 'a]b')).toBe('Names can’t contain [ or ]');
    });
});

describe('bins', () => {
    it('labels each bucket by its lower bound, anchored at 0', () => {
        expect(binSql('"sales"', 100)).toBe('FLOOR("sales" / 100) * 100');
        expect(binSql('"x"', 10, 5)).toBe('FLOOR(("x" - 5) / 10) * 10 + 5');
        expect(binOf(-1, 10)).toBe(-10);
        expect(binOf(99.99, 100)).toBe(0);
        expect(binOf(null, 10)).toBeNull();
    });

    it('refuses a size of 0 from a parameter', () => {
        const bin = {
            id: 'b',
            name: 'Sales (bin)',
            source: 'bin' as const,
            of: 'sales',
            size: { parameter: 'n' },
            dataType: 'float' as const,
            role: 'dimension' as const,
            kind: 'discrete' as const,
            defaultAggregation: 'count' as const,
        };
        expect(binSize(bin, [{ ...range, value: 0 }])).toEqual({
            ok: false,
            error: 'Bin "Sales (bin)" needs a size above 0 (it is 0)',
        });
    });

    it('suggests a round size', () => {
        expect(niceStep(46.57)).toBe(50);
        expect(niceStep(0.013)).toBe(0.02);
        // 50 rows from 1.8 to 1799 → about 25 bins → 71.9 → 100
        expect(suggestBinSize(1.8, 1799, 50)).toBe(100);
        expect(suggestBinSize(5, 5, 50)).toBe(1);
    });
});

describe('groups', () => {
    const group: GroupField = {
        id: 'g',
        name: 'Region (group)',
        source: 'group',
        of: 'region',
        groups: [
            { label: 'Coast', members: ['West', "O'Hare"] },
            { label: 'None', members: [null] },
        ],
        includeOther: false,
        dataType: 'string',
        role: 'dimension',
        kind: 'discrete',
        defaultAggregation: 'count',
    };

    it('compiles to CASE with quoted members', () => {
        expect(groupSql('"region"', group, 'string')).toBe(
            `CASE WHEN "region" IN ('West', 'O''Hare') THEN 'Coast' WHEN "region" IS NULL THEN 'None' ELSE "region" END`,
        );
        expect(groupSql('"q"', { ...group, groups: [], includeOther: true }, 'integer')).toBe(
            `'Other'`,
        );
        expect(
            groupSql('"q"', { ...group, groups: [{ label: 'Few', members: [1, 2] }] }, 'integer'),
        ).toBe(`CASE WHEN "q" IN (1, 2) THEN 'Few' ELSE CAST("q" AS VARCHAR) END`);
    });

    it('maps in JS the same way', () => {
        expect(groupOf('West', group)).toBe('Coast');
        expect(groupOf(null, group)).toBe('None');
        expect(groupOf('East', group)).toBe('East');
        expect(groupOf('East', { ...group, includeOther: true })).toBe('Other');
    });

    it('moves a member to its new group', () => {
        expect(assignMembers(group.groups, 'East side', ['East', 'West'])).toEqual([
            { label: 'Coast', members: ["O'Hare"] },
            { label: 'None', members: [null] },
            { label: 'East side', members: ['East', 'West'] },
        ]);
    });
});

describe('sets', () => {
    const base = {
        source: 'set' as const,
        of: 'region',
        dataType: 'boolean' as const,
        role: 'dimension' as const,
        kind: 'discrete' as const,
        defaultAggregation: 'count' as const,
    };
    const fixed: SetField = {
        ...base,
        id: 'west',
        name: 'West',
        definition: { kind: 'fixed', members: ['West', null] },
    };
    const top: SetField = {
        ...base,
        id: 'top',
        name: 'Top',
        definition: {
            kind: 'topN',
            direction: 'top',
            n: { parameter: 'n' },
            by: 'sales',
            aggregation: 'sum',
        },
    };
    const sets = [fixed, top];
    const env: SetEnv = {
        parameters: [range],
        findSet: (id) => sets.find((set) => set.id === id),
        dimension: () => ({ ok: true, value: { sql: '"region"', dataType: 'string' } }),
        aggregate: (id, aggregation) => ({
            ok: true,
            value: `${aggregation.toUpperCase()}("${id}")`,
        }),
        formula: () => ({ ok: false, error: 'no formulas here' }),
    };

    it('a fixed set is IN, null-safe', () => {
        expect(setMembershipSql(fixed, env)).toEqual({
            ok: true,
            value: `(COALESCE("region" IN ('West'), FALSE) OR "region" IS NULL)`,
        });
        expect(
            setMembershipSql({ ...fixed, definition: { kind: 'fixed', members: [] } }, env),
        ).toEqual({ ok: true, value: 'FALSE' });
    });

    it('a Top N set reads its CTE, ordered and cut at the parameter', () => {
        const test = setMembershipSql(top, env);
        expect(test.ok && setCtesReadBy(test.value)).toEqual(['top']);
        expect(setCteSql(top, 'ctx', env)).toEqual({
            ok: true,
            value:
                'SELECT "region" AS "m"\nFROM ctx\nGROUP BY ALL\n' +
                'ORDER BY SUM("sales") DESC NULLS LAST, "m" ASC NULLS LAST\nLIMIT 5',
        });
        expect(setCteName('a"b')).toBe('$set_a"b');
        expect(setCtesReadBy('EXISTS (SELECT 1 FROM "$set_a""b")')).toEqual(['a"b']);
        expect(setCtesReadBy(`'"$set_fake"'`)).toEqual(['fake']);
    });

    it('combines with OR / AND / AND NOT, on the same field only', () => {
        const union: SetField = {
            ...base,
            id: 'u',
            name: 'U',
            definition: { kind: 'combined', left: 'west', right: 'top', op: 'leftExcept' },
        };
        const result = setMembershipSql(union, env);
        expect(result.ok && result.value).toMatch(
            /^\(\(COALESCE.* AND NOT EXISTS \(SELECT 1 FROM "\$set_top"/,
        );
        const elsewhere = { ...top, of: 'category' };
        const mixed = setMembershipSql(union, {
            ...env,
            findSet: (id) => (id === 'top' ? elsewhere : fixed),
        });
        expect(mixed).toEqual({ ok: false, error: 'Set "U" combines sets on different fields' });
        expect(combineMembers(['a', 'b'], ['b', 'c'], 'union')).toEqual(['a', 'b', 'c']);
        expect(combineMembers(['a', 'b'], ['b', 'c'], 'rightExcept')).toEqual(['c']);
    });
});

describe('hierarchies', () => {
    const workbook = addDataSource(createWorkbook(), ordersDataSource);

    it('drops a field onto another to make a hierarchy, then onto a level to extend it', () => {
        let next = dropOnField(workbook, 'orders', 'state', 'region');
        expect(next.dataSources[0].hierarchies).toEqual([
            { id: 'h1', name: 'Region, Hierarchy', levels: ['region', 'state'] },
        ]);
        // Onto the top level: goes right below it
        next = dropOnField(next, 'orders', 'city', 'region');
        expect(next.dataSources[0].hierarchies[0].levels).toEqual(['region', 'city', 'state']);
        // Same spot again changes nothing
        expect(dropOnField(next, 'orders', 'city', 'region')).toBe(next);
    });

    it('moves a field out of its old hierarchy, which goes when it has one level left', () => {
        let next = addHierarchy(workbook, 'orders', {
            name: 'Product',
            levels: ['category', 'sub_category'],
        });
        next = dropOnField(next, 'orders', 'sub_category', 'region');
        expect(next.dataSources[0].hierarchies).toEqual([
            { id: 'h2', name: 'Region, Hierarchy', levels: ['region', 'sub_category'] },
        ]);
        next = removeFromHierarchy(next, 'orders', 'region');
        expect(next.dataSources[0].hierarchies).toEqual([]);
    });

    it('names new fields without clashing', () => {
        expect(freeFieldName(ordersDataSource, 'Sales')).toBe('Sales 2');
        expect(freeFieldName(ordersDataSource, 'Sales (bin)')).toBe('Sales (bin)');
    });
});
