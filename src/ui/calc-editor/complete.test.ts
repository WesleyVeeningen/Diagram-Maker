import type { Parameter } from '../../spec/index.ts';
import { ordersDataSource } from '../../spec/examples/orders.ts';
import { applyCompletion, completionsAt, type CompletionEnv } from './complete.ts';

const topN: Parameter = {
    id: 'top_n',
    name: 'Top N',
    dataType: 'integer',
    value: 10,
    allowed: { kind: 'all' },
};

const env: CompletionEnv = { fields: ordersDataSource.fields, parameters: [topN] };

// Completions at the | in the source
function at(marked: string, environment = env) {
    const caret = marked.indexOf('|');
    const source = marked.replace('|', '');
    return { source, caret, list: completionsAt(source, caret, environment) };
}

const labels = (marked: string) => at(marked).list?.items.map((item) => item.label) ?? [];

describe('completionsAt', () => {
    it('offers functions from the catalog for a word', () => {
        const { list } = at('SU|');
        expect(list?.from).toBe(0);
        expect(list?.to).toBe(2);
        expect(list?.items[0]).toMatchObject({ kind: 'function', label: 'SUM', insert: 'SUM(' });
        expect(list?.items[0].description).toBeTruthy();
    });

    it('offers fields by name after functions', () => {
        const items = at('Sal|').list?.items ?? [];
        expect(items).toContainEqual(
            expect.objectContaining({ kind: 'field', label: 'Sales', insert: '[Sales]' }),
        );
    });

    it('offers keywords, but not TRUE, FALSE or NULL', () => {
        expect(labels('IF [Sales] > 0 TH|')).toContain('THEN');
        expect(labels('NU|')).not.toContain('NULL');
    });

    it('offers fields inside an open bracket, matching anywhere in the name', () => {
        const { list } = at('SUM([pro|');
        expect(list?.from).toBe(4);
        expect(list?.items.map((item) => item.label)).toEqual(
            expect.arrayContaining(['Product', 'Profit']),
        );
        expect(labels('[rofit|')).toEqual(['Profit']);
    });

    it('offers parameters after [Parameters].[', () => {
        const { list } = at('[Parameters].[|');
        expect(list?.items).toEqual([
            expect.objectContaining({ kind: 'parameter', label: 'Top N', insert: '[Top N]' }),
        ]);
    });

    it('offers [Parameters] itself inside a bracket when there are parameters', () => {
        expect(labels('[Par|')).toContain('Parameters');
        expect(at('[Par|', { ...env, parameters: [] }).list).toBeNull();
    });

    it('never offers the calc being edited', () => {
        expect(labels('[Sal|')).toContain('Sales');
        const own = at('[Sal|', { ...env, fieldId: 'sales' }).list;
        expect(own?.items.map((item) => item.label) ?? []).not.toContain('Sales');
    });

    it('offers nothing in strings, comments, numbers or after a dot', () => {
        expect(at('"SU|').list).toBeNull();
        expect(at('// SU|').list).toBeNull();
        expect(at('/* SU|').list).toBeNull();
        expect(at('1e|').list).toBeNull();
        expect(at('x.su|').list).toBeNull();
    });

    it('offers again after a closed string or comment', () => {
        expect(labels('"a" + SU|')).toContain('SUM');
        expect(labels('/* a */ SU|')).toContain('SUM');
    });
});

describe('applyCompletion', () => {
    it('replaces the typed word and puts the caret after the (', () => {
        const { source, list } = at('SU|');
        const result = applyCompletion(source, list!, list!.items[0]);
        expect(result).toEqual({ text: 'SUM(', caret: 4 });
    });

    it('steps over a ( that is already there', () => {
        const { source, list } = at('SU|([Sales])');
        const result = applyCompletion(source, list!, list!.items[0]);
        expect(result).toEqual({ text: 'SUM([Sales])', caret: 4 });
    });

    it('replaces a closing ] right after the caret', () => {
        const { source, list } = at('SUM([Pro|])');
        const profit = list!.items.find((item) => item.label === 'Profit')!;
        const result = applyCompletion(source, list!, profit);
        expect(result).toEqual({ text: 'SUM([Profit])', caret: 12 });
    });

    it('escapes ] in field names', () => {
        const fields = [{ ...ordersDataSource.fields[0], name: 'a]b' }];
        const { source, list } = at('[a|', { fields, parameters: [] });
        expect(applyCompletion(source, list!, list!.items[0]).text).toBe('[a]]b]');
    });
});
