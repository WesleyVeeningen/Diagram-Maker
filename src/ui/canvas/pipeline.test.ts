import type { Row } from '../../compiler/index.ts';
import {
    addAnalyticsItem,
    addFieldToShelf,
    type Parameter,
    type Workbook,
} from '../../spec/index.ts';
import { mockWorkbook } from '../mockWorkbook.ts';
import { createViewPipeline, type ViewState } from './pipeline.ts';

// A query whose answers the test hands out by hand, in any order
function fakeQuery() {
    const calls: {
        sql: string;
        signal: AbortSignal;
        resolve(rows: Row[]): void;
        reject(error: unknown): void;
    }[] = [];
    const query = (sql: string, signal: AbortSignal) =>
        new Promise<Row[]>((resolve, reject) => {
            calls.push({ sql, signal, resolve, reject });
            signal.addEventListener('abort', () =>
                reject(new DOMException('cancelled', 'AbortError')),
            );
        });
    return { calls, query };
}

const regionRows: Row[] = [
    { d0: 'East', m0: 10 },
    { d0: 'West', m0: 30 },
];

function sheetOf(workbook: Workbook) {
    return { sheet: workbook.sheets[0], dataSource: workbook.dataSources[0] };
}

function setup() {
    vi.useFakeTimers();
    const { calls, query } = fakeQuery();
    const states: ViewState[] = [];
    const pipeline = createViewPipeline({ query, onChange: (s) => states.push(s) });
    let wb = mockWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' });
    const regionOnly = sheetOf(wb);
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' });
    const bars = { sheet: sheetOf(wb).sheet, dataSource: regionOnly.dataSource };
    return { calls, states, pipeline, regionOnly, bars };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('createViewPipeline', () => {
    it('is empty without pills and never queries', () => {
        const { calls, pipeline } = setup();
        const { sheet, dataSource } = sheetOf(mockWorkbook());
        pipeline.update(sheet, dataSource);
        vi.runAllTimers();
        expect(pipeline.state.phase).toBe('empty');
        expect(calls).toHaveLength(0);
    });

    it('waits a moment, queries once and assembles the result', async () => {
        const { calls, pipeline, bars } = setup();
        pipeline.update(bars.sheet, bars.dataSource);
        expect(pipeline.state.phase).toBe('loading');
        expect(calls).toHaveLength(0);

        vi.runAllTimers();
        expect(calls).toHaveLength(1);
        calls[0].resolve(regionRows);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        expect(pipeline.state.view?.input.encoding.markType).toBe('bar');
        expect(pipeline.state.view?.grid.marks).toHaveLength(2);
    });

    it('keys marks by every dimension, also one on a continuous axis', async () => {
        const { calls, pipeline } = setup();
        let wb = mockWorkbook();
        wb = addFieldToShelf(
            wb,
            'sheet1',
            'order_date',
            { shelf: 'columns' },
            { date: { mode: 'trunc', level: 'month' }, kind: 'continuous' },
        );
        wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'rows' });
        const { sheet, dataSource } = sheetOf(wb);
        pipeline.update(sheet, dataSource);
        vi.runAllTimers();
        calls[0].resolve([
            { d0: '2023-01-01', m0: 1 },
            { d0: '2023-02-01', m0: 2 },
        ]);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        // Without the date in the key, both points would have the key []
        expect(pipeline.state.view?.input.encoding.key).toEqual(['d0']);
    });

    it('leaves complete keys to the renderer', async () => {
        const { calls, pipeline, bars } = setup();
        pipeline.update(bars.sheet, bars.dataSource);
        vi.runAllTimers();
        calls[0].resolve(regionRows);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        expect(pipeline.state.view?.input.encoding.key).toBeUndefined();
    });

    it('draws a reference line at a parameter, by its value now', async () => {
        const { calls, pipeline, bars } = setup();
        const target: Parameter = {
            id: 'target',
            name: 'Target',
            dataType: 'float',
            value: 25,
            allowed: { kind: 'all' },
        };
        const sales = bars.sheet.columns[0];
        const wb = addAnalyticsItem({ ...mockWorkbook(), sheets: [bars.sheet] }, bars.sheet.id, {
            kind: 'referenceLine',
            scope: 'table',
            axisPillId: sales.id,
            value: { source: 'parameter', parameter: 'target' },
            label: { mode: 'value' },
        });
        pipeline.update(wb.sheets[0], bars.dataSource, [target]);
        vi.runAllTimers();
        calls[0].resolve(regionRows);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        const [group] = pipeline.state.view!.analytics.groups;
        expect(group.type === 'reference' && group.lines.map((line) => line.value)).toEqual([25]);

        // A parameter that holds no number draws nothing
        pipeline.update(wb.sheets[0], bars.dataSource, [{ ...target, value: 'x' }]);
        vi.runAllTimers();
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        expect(pipeline.state.view!.analytics.groups).toEqual([]);
    });

    it('cancels the older query and never shows its answer', async () => {
        const { calls, pipeline, regionOnly, bars } = setup();
        pipeline.update(regionOnly.sheet, regionOnly.dataSource);
        vi.runAllTimers();
        pipeline.update(bars.sheet, bars.dataSource);
        vi.runAllTimers();

        expect(calls).toHaveLength(2);
        expect(calls[0].signal.aborted).toBe(true);
        // The stale answer arrives anyway: dropped
        calls[0].resolve([{ d0: 'East' }]);
        calls[1].resolve(regionRows);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        expect(pipeline.state.view?.input.encoding.markType).toBe('bar');
    });

    it('merges a burst of changes into one query', () => {
        const { calls, pipeline, regionOnly, bars } = setup();
        pipeline.update(regionOnly.sheet, regionOnly.dataSource);
        pipeline.update(bars.sheet, bars.dataSource);
        pipeline.update(regionOnly.sheet, regionOnly.dataSource);
        vi.runAllTimers();
        expect(calls).toHaveLength(1);
    });

    it('draws a result it has seen before without querying again', async () => {
        const { calls, pipeline, regionOnly, bars } = setup();
        pipeline.update(bars.sheet, bars.dataSource);
        vi.runAllTimers();
        calls[0].resolve(regionRows);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));

        pipeline.update(regionOnly.sheet, regionOnly.dataSource);
        pipeline.update(bars.sheet, bars.dataSource);
        // Straight to ready, no loading phase and no new query
        expect(pipeline.state.phase).toBe('ready');
        vi.runAllTimers();
        expect(calls).toHaveLength(1);
    });

    it('keeps the last good view when the sheet stops compiling', async () => {
        const { calls, pipeline, bars } = setup();
        pipeline.update(bars.sheet, bars.dataSource);
        vi.runAllTimers();
        calls[0].resolve(regionRows);
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('ready'));
        const good = pipeline.state.view;

        // A discrete pill after a continuous one is an error (risk R1)
        const broken = { ...bars.sheet, columns: [...bars.sheet.columns, bars.sheet.rows[0]] };
        pipeline.update(broken, bars.dataSource);
        expect(pipeline.state.phase).toBe('invalid');
        expect(pipeline.state.view).toBe(good);
        expect(pipeline.state.diagnostics[0].severity).toBe('error');
    });

    it('reports a failed query and stays quiet after dispose', async () => {
        const { calls, pipeline, bars, states } = setup();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        pipeline.update(bars.sheet, bars.dataSource);
        vi.runAllTimers();
        calls[0].reject(new Error('Binder Error'));
        await vi.waitFor(() => expect(pipeline.state.phase).toBe('failed'));
        expect(pipeline.state.error).toBe('Binder Error');

        const seen = states.length;
        pipeline.dispose();
        pipeline.update(bars.sheet, bars.dataSource);
        expect(states).toHaveLength(seen);
    });
});
