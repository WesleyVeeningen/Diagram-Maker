// @vitest-environment node
// Dashboard actions end to end: build a workbook with the spec helpers, select marks on a
// source sheet the way a chart reports them (describeMarks over the query rows), run the
// engine, then compile and query the target sheets in DuckDB on fixtures/orders.csv. The
// expected numbers come from reading the CSV in plain JS, not from DuckDB.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compile, type Row } from '../../compiler/index.ts';
import { openOrders } from '../../compiler/duckdbTesting.ts';
import {
    addCalculatedField,
    addDashboard,
    addDataSource,
    addField,
    addFieldToShelf,
    addFilter,
    addParameter,
    addSheet,
    createWorkbook,
    ordersDataSource,
    type Action,
    type DateOption,
    type Scalar,
    type Workbook,
} from '../../spec/index.ts';
import { newSetField } from '../../calc/params/fields.ts';
import {
    describeMarks,
    highlightKeys,
    runActions,
    saveAction,
    type ActionEvent,
    type DrawnView,
} from './index.ts';

// ---------------------------------------------------------------------------------------
// The CSV, read by hand
// ---------------------------------------------------------------------------------------

type Order = Record<string, string>;

function parseCsv(text: string): Order[] {
    const records: string[][] = [];
    let record: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (c === '"') quoted = false;
            else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') {
            record.push(cell);
            cell = '';
        } else if (c === '\n' || c === '\r') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            record.push(cell);
            cell = '';
            if (record.some((v) => v !== '')) records.push(record);
            record = [];
        } else cell += c;
    }
    if (cell !== '' || record.length) records.push([...record, cell]);
    const [header, ...rest] = records;
    return rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const orders = parseCsv(
    readFileSync(path.resolve(import.meta.dirname, '../../../fixtures/orders.csv'), 'utf8'),
);

const cents = (n: number) => Math.round(n * 100) / 100;

// SUM(sales) per value of `by`, over the orders that pass `where`
function expectedSums(by: string, where: (o: Order) => boolean = () => true) {
    const out: Record<string, number> = {};
    for (const o of orders.filter(where)) out[o[by]] = (out[o[by]] ?? 0) + Number(o.sales);
    for (const k of Object.keys(out)) out[k] = cents(out[k]);
    return out;
}

// ---------------------------------------------------------------------------------------
// DuckDB
// ---------------------------------------------------------------------------------------

let db: Awaited<ReturnType<typeof openOrders>>;
beforeAll(async () => {
    db = await openOrders(ordersDataSource);
});
afterAll(() => db?.close());

function view(workbook: Workbook, sheetId: string): DrawnView & { dims: string[] } {
    const sheet = workbook.sheets.find((s) => s.id === sheetId)!;
    const dataSource = workbook.dataSources.find((d) => d.id === sheet.dataSourceId)!;
    const compiled = compile(sheet, dataSource, { parameters: workbook.parameters });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics, null, 2));
    const rows: Row[] = compiled.sql ? db.run(compiled.sql) : [];
    const dims = compiled.plan.columns.filter((c) => c.role === 'dimension').map((c) => c.name);
    return { columns: compiled.plan.columns, rows, dims };
}

// The marks a chart draws: one per row, keyed by the dimension values
function drawn(v: ReturnType<typeof view>) {
    return v.rows.map((row, i) => {
        const key = v.dims.map((d) => row[d] ?? null);
        return { key, keyId: JSON.stringify(key), row: i };
    });
}

// Select the marks whose key passes `pick` on a sheet of the dashboard
function event(
    workbook: Workbook,
    sheetId: string,
    pick: (key: Scalar[]) => boolean,
    kind: ActionEvent['kind'] = 'select',
): ActionEvent {
    const v = view(workbook, sheetId);
    const marks = drawn(v);
    const keys = marks.filter((m) => pick(m.key)).map((m) => m.key);
    const described = describeMarks(v, marks, keys);
    return { kind, dashboardId: 'dash', sheetId, ...described };
}

function cleared(workbook: Workbook, sheetId: string): ActionEvent {
    return event(workbook, sheetId, () => false);
}

// First dimension → first measure, in cents
function sums(workbook: Workbook, sheetId: string): Record<string, number> {
    const v = view(workbook, sheetId);
    return Object.fromEntries(v.rows.map((r) => [String(r.d0), cents(Number(r.m0))]));
}

// Two-dimension sheets: "East|Furniture" → SUM(Sales)
function pairSums(workbook: Workbook, sheetId: string): Record<string, number> {
    const v = view(workbook, sheetId);
    return Object.fromEntries(v.rows.map((r) => [`${r.d0}|${r.d1}`, cents(Number(r.m0))]));
}

function sheetWith(
    workbook: Workbook,
    id: string,
    dims: { field: string; date?: DateOption }[],
    measure = 'sales',
): Workbook {
    let wb = addSheet(workbook, { dataSourceId: 'orders', id, name: id });
    for (const dim of dims)
        wb = addFieldToShelf(
            wb,
            id,
            dim.field,
            { shelf: 'rows' },
            dim.date ? { date: dim.date } : {},
        );
    return addFieldToShelf(wb, id, measure, { shelf: 'columns' });
}

// Sales by region, Sales by category, Sales by region and category, on one dashboard
function base(): Workbook {
    let wb = addDataSource(createWorkbook(), ordersDataSource);
    wb = sheetWith(wb, 'regions', [{ field: 'region' }]);
    wb = sheetWith(wb, 'categories', [{ field: 'category' }]);
    wb = sheetWith(wb, 'detail', [{ field: 'region' }, { field: 'category' }]);
    return addDashboard(wb, { id: 'dash', name: 'Dashboard' });
}

function filterAction(changes: Partial<Extract<Action, { kind: 'filter' }>> = {}): Action {
    return {
        id: 'a1',
        name: 'Filter by region',
        kind: 'filter',
        sources: ['regions'],
        runOn: 'select',
        targets: ['categories'],
        singleSelectOnly: false,
        fields: { mode: 'all' },
        onClear: 'showAll',
        ...changes,
    };
}

const run = (workbook: Workbook, e: ActionEvent) => runActions(e, workbook).workbook;

// ---------------------------------------------------------------------------------------

describe('filter actions', () => {
    it('clicking a region filters the other sheet to that region', () => {
        const wb = saveAction(base(), 'dash', filterAction());
        const after = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'North'),
        );

        expect(sums(after, 'categories')).toEqual(
            expectedSums('category', (o) => o.region === 'North'),
        );
        // Written as a dimension filter that says which action made it
        const filter = after.sheets.find((s) => s.id === 'categories')!.filters[0];
        expect(filter).toMatchObject({
            field: 'region',
            stage: 'dimension',
            origin: { actionId: 'a1' },
            condition: { kind: 'tuples', values: [['North']], exclude: false },
        });
        // The source sheet itself is untouched
        expect(after.sheets.find((s) => s.id === 'regions')!.filters).toEqual([]);
    });

    it('several marks keep each of them', () => {
        const wb = saveAction(base(), 'dash', filterAction());
        const picked = ['East', 'West'];
        const after = run(
            wb,
            event(wb, 'regions', ([r]) => picked.includes(String(r))),
        );
        expect(sums(after, 'categories')).toEqual(
            expectedSums('category', (o) => picked.includes(o.region)),
        );
    });

    it('keeps the exact combinations, not every pairing of their values', () => {
        const wb = saveAction(
            base(),
            'dash',
            filterAction({ sources: ['detail'], targets: ['detail', 'categories'] }),
        );
        const picked = ['East|Furniture', 'West|Technology'];
        const after = run(
            wb,
            event(wb, 'detail', ([r, c]) => picked.includes(`${r}|${c}`)),
        );

        const both = (o: Order) => picked.includes(`${o.region}|${o.category}`);
        const expected: Record<string, number> = {};
        for (const o of orders.filter(both)) {
            const k = `${o.region}|${o.category}`;
            expected[k] = cents((expected[k] ?? 0) + Number(o.sales));
        }
        // Two marks, not the four of East/West × Furniture/Technology
        expect(pairSums(after, 'detail')).toEqual(expected);
        expect(sums(after, 'categories')).toEqual(expectedSums('category', both));
    });

    it('selected fields filter on the mapped fields only', () => {
        const wb = saveAction(
            base(),
            'dash',
            filterAction({
                sources: ['detail'],
                fields: { mode: 'selected', pairs: [{ source: 'category', target: 'category' }] },
                targets: ['regions'],
            }),
        );
        // East Furniture is picked, but only Furniture reaches the target: every region's
        const after = run(
            wb,
            event(wb, 'detail', ([r, c]) => r === 'East' && c === 'Furniture'),
        );
        expect(sums(after, 'regions')).toEqual(
            expectedSums('region', (o) => o.category === 'Furniture'),
        );
    });

    it('a target on a data source without the fields is left alone', () => {
        // Another data source with no Region field at all
        let wb = addDataSource(base(), {
            ...ordersDataSource,
            id: 'other',
            name: 'Other',
            fields: ordersDataSource.fields.filter((f) => f.id !== 'region'),
        });
        wb = addSheet(wb, { dataSourceId: 'other', id: 'elsewhere', name: 'Elsewhere' });
        wb = saveAction(wb, 'dash', filterAction({ targets: ['elsewhere', 'categories'] }));
        const outcome = runActions(
            event(wb, 'regions', ([r]) => r === 'North'),
            wb,
        );
        expect(outcome.workbook.sheets.find((s) => s.id === 'elsewhere')!.filters).toEqual([]);
        // The other target still gets its filter
        expect(outcome.workbook.sheets.find((s) => s.id === 'categories')!.filters).toHaveLength(1);
    });

    it('filters by a month picked on a date sheet', () => {
        let wb = sheetWith(base(), 'months', [
            { field: 'order_date', date: { mode: 'trunc', level: 'month' } },
        ]);
        wb = saveAction(wb, 'dash', filterAction({ sources: ['months'], targets: ['regions'] }));
        const after = run(
            wb,
            event(wb, 'months', ([m]) => String(m).startsWith('2023-03')),
        );
        expect(sums(after, 'regions')).toEqual(
            expectedSums('region', (o) => o.order_date.startsWith('2023-03')),
        );
    });

    describe('clearing the selection', () => {
        const all = () => expectedSums('category');
        const north = () => expectedSums('category', (o) => o.region === 'North');

        it('show all values removes the filter', () => {
            const wb = saveAction(base(), 'dash', filterAction({ onClear: 'showAll' }));
            const filtered = run(
                wb,
                event(wb, 'regions', ([r]) => r === 'North'),
            );
            expect(sums(filtered, 'categories')).toEqual(north());
            const after = run(filtered, cleared(filtered, 'regions'));
            expect(sums(after, 'categories')).toEqual(all());
            expect(after.sheets.find((s) => s.id === 'categories')!.filters).toEqual([]);
        });

        it('keep filtered values leaves it', () => {
            const wb = saveAction(base(), 'dash', filterAction({ onClear: 'keep' }));
            const filtered = run(
                wb,
                event(wb, 'regions', ([r]) => r === 'North'),
            );
            const after = run(filtered, cleared(filtered, 'regions'));
            expect(after).toBe(filtered);
            expect(sums(after, 'categories')).toEqual(north());
        });

        it('exclude all values shows nothing', () => {
            const wb = saveAction(base(), 'dash', filterAction({ onClear: 'excludeAll' }));
            // Saving it already empties the target, like a master-detail view
            expect(sums(wb, 'categories')).toEqual({});
            const filtered = run(
                wb,
                event(wb, 'regions', ([r]) => r === 'North'),
            );
            expect(sums(filtered, 'categories')).toEqual(north());
            const after = run(filtered, cleared(filtered, 'regions'));
            expect(sums(after, 'categories')).toEqual({});
        });
    });

    it('single select only ignores a multi-mark selection', () => {
        const wb = saveAction(base(), 'dash', filterAction({ singleSelectOnly: true }));
        const two = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'East' || r === 'West'),
        );
        expect(two).toBe(wb);
        const one = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'West'),
        );
        expect(sums(one, 'categories')).toEqual(
            expectedSums('category', (o) => o.region === 'West'),
        );
    });

    it('the same selection twice changes nothing the second time', () => {
        const wb = saveAction(base(), 'dash', filterAction());
        const once = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'North'),
        );
        expect(
            run(
                once,
                event(once, 'regions', ([r]) => r === 'North'),
            ),
        ).toBe(once);
    });
});

describe('change parameter actions', () => {
    function withPick(): Workbook {
        let wb = addParameter(base(), {
            id: 'pick',
            name: 'Region pick',
            dataType: 'string',
            value: 'None',
            allowed: { kind: 'all' },
        });
        // Sales of the picked region only
        wb = addCalculatedField(wb, 'orders', {
            id: 'picked_sales',
            name: 'Picked sales',
            formula: 'IF [Region] = [Parameters].[Region pick] THEN [Sales] END',
            dataType: 'float',
            role: 'measure',
            defaultAggregation: 'sum',
        });
        return sheetWith(wb, 'picked', [{ field: 'category' }], 'picked_sales');
    }

    const parameterAction = (changes: Partial<Extract<Action, { kind: 'parameter' }>> = {}) =>
        ({
            id: 'a2',
            name: 'Pick region',
            kind: 'parameter',
            sources: ['regions'],
            runOn: 'select',
            parameterId: 'pick',
            field: 'region',
            onClear: { mode: 'set', value: 'None' },
            ...changes,
        }) satisfies Action;

    it('a clicked region goes to the parameter, and the sheet that reads it re-queries', () => {
        const wb = saveAction(withPick(), 'dash', parameterAction());
        const after = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'West'),
        );
        expect(after.parameters[0].value).toBe('West');
        expect(sums(after, 'picked')).toEqual(expectedSums('category', (o) => o.region === 'West'));
        // Clearing sets it back
        const reset = run(after, cleared(after, 'regions'));
        expect(reset.parameters[0].value).toBe('None');
    });

    it('several marks are combined with the aggregation', () => {
        let wb = addParameter(base(), {
            id: 'total',
            name: 'Total',
            dataType: 'float',
            value: 0,
            allowed: { kind: 'all' },
        });
        wb = saveAction(wb, 'dash', {
            ...parameterAction(),
            parameterId: 'total',
            field: 'sales',
            aggregation: 'sum',
            onClear: { mode: 'keep' },
        });
        const after = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'North' || r === 'East'),
        );
        const expected = expectedSums('region');
        expect(cents(after.parameters[0].value as number)).toBe(
            cents(expected.North + expected.East),
        );
        // Keep on clear
        expect(run(after, cleared(after, 'regions'))).toBe(after);
    });

    it('several different values without an aggregation leave it alone', () => {
        const wb = saveAction(withPick(), 'dash', parameterAction());
        expect(
            run(
                wb,
                event(wb, 'regions', ([r]) => r === 'North' || r === 'East'),
            ),
        ).toBe(wb);
    });

    it('a value the parameter does not allow is ignored', () => {
        let wb = withPick();
        wb = {
            ...wb,
            parameters: [
                {
                    ...wb.parameters[0],
                    allowed: { kind: 'list', values: [{ value: 'None' }, { value: 'East' }] },
                },
            ],
        };
        wb = saveAction(wb, 'dash', parameterAction());
        expect(
            run(
                wb,
                event(wb, 'regions', ([r]) => r === 'West'),
            ),
        ).toBe(wb);
        expect(
            run(
                wb,
                event(wb, 'regions', ([r]) => r === 'East'),
            ).parameters[0].value,
        ).toBe('East');
    });
});

describe('change set values actions', () => {
    function withSet(onClear: 'keep' | 'addAll' | 'removeAll'): Workbook {
        let wb = addField(
            base(),
            'orders',
            newSetField(
                ordersDataSource.fields.find((f) => f.id === 'region')!,
                { kind: 'fixed', members: [] },
                'Picked regions',
            ),
        );
        const setId = wb.dataSources[0].fields.at(-1)!.id;
        // Categories, counting only the regions in the set
        wb = addFilter(wb, 'categories', {
            field: setId,
            stage: 'dimension',
            condition: { kind: 'list', values: [true], exclude: false },
        });
        return saveAction(wb, 'dash', {
            id: 'a3',
            name: 'Pick regions',
            kind: 'set',
            sources: ['regions'],
            runOn: 'select',
            setField: setId,
            mode: 'assign',
            onClear,
        });
    }

    it('assigns the clicked regions to the set', () => {
        const wb = withSet('keep');
        expect(sums(wb, 'categories')).toEqual({});
        const picked = ['East', 'West'];
        const after = run(
            wb,
            event(wb, 'regions', ([r]) => picked.includes(String(r))),
        );
        expect(after.dataSources[0].fields.at(-1)).toMatchObject({
            definition: { kind: 'fixed', members: ['East', 'West'] },
        });
        expect(sums(after, 'categories')).toEqual(
            expectedSums('category', (o) => picked.includes(o.region)),
        );
        // A new click replaces the members (assign), it doesn't add to them
        const again = run(
            after,
            event(after, 'regions', ([r]) => r === 'North'),
        );
        expect(sums(again, 'categories')).toEqual(
            expectedSums('category', (o) => o.region === 'North'),
        );
        expect(run(again, cleared(again, 'regions'))).toBe(again);
    });

    it('clearing adds every value', () => {
        const wb = withSet('addAll');
        const picked = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'North'),
        );
        const after = run(picked, cleared(picked, 'regions'));
        expect(sums(after, 'categories')).toEqual(expectedSums('category'));
    });

    it('clearing removes every value', () => {
        const wb = withSet('removeAll');
        const picked = run(
            wb,
            event(wb, 'regions', ([r]) => r === 'North'),
        );
        const after = run(picked, cleared(picked, 'regions'));
        expect(sums(after, 'categories')).toEqual({});
    });
});

describe('highlight actions', () => {
    it('picks out the matching marks on another sheet, with no query change', () => {
        const wb = saveAction(base(), 'dash', {
            id: 'a4',
            name: 'Highlight region',
            kind: 'highlight',
            sources: ['regions'],
            runOn: 'hover',
            targets: ['detail', 'categories'],
            fields: { mode: 'all' },
        });
        const outcome = runActions(
            event(wb, 'regions', ([r]) => r === 'North', 'hover'),
            wb,
        );
        expect(outcome.workbook).toBe(wb);
        const [change] = outcome.highlights;
        expect(change.targets).toEqual(['detail', 'categories']);

        // The detail sheet has Region: its North marks stand out
        const detail = view(wb, 'detail');
        const detailMarks = describeMarks(detail, drawn(detail));
        const keys = highlightKeys([change.match!], detailMarks.fields, detailMarks.marks)!;
        const northCategories = Object.keys(
            expectedSums('category', (o) => o.region === 'North'),
        ).sort();
        expect(keys.map(([r]) => r)).toEqual(northCategories.map(() => 'North'));
        expect(keys.map(([, c]) => c).sort()).toEqual(northCategories);

        // Categories has no Region: not dimmed at all
        const categories = view(wb, 'categories');
        const categoryMarks = describeMarks(categories, drawn(categories));
        expect(
            highlightKeys([change.match!], categoryMarks.fields, categoryMarks.marks),
        ).toBeNull();
    });
});
