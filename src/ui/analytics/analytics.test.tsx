import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { RenderInput } from '../../render/index.ts';
import { addFieldToShelf, type Workbook } from '../../spec/index.ts';
import { blankWorkbook } from '../../spec/testing.ts';
import { EditorContext } from '../context.ts';
import { createEditorStore, type EditorStore } from '../store/editorStore.ts';
import { AnalyticsLayer } from './AnalyticsLayer.tsx';
import { AnalyticsPane } from './AnalyticsPane.tsx';
import { dropCommand, dropContext, palette, targetsFor } from './catalog.ts';
import { clearTotalsCommand, pillCaptions, updateItemCommand } from './commands.ts';
import { useAnalyticsUi } from './uiState.ts';

// Region and Segment down, SUM(Sales) across
function workbook(): Workbook {
    let wb = blankWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' });
    wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'rows' }, { id: 'p2' });
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' }, { id: 'p3' });
    return wb;
}

// What the renderer would have drawn: one SUM(Sales) axis across, two header levels down.
// Only the parts the drop zones read.
function input(trendable = false): RenderInput {
    return {
        layout: {
            axes: [{ id: 'x:p3', orientation: 'x', field: 'm0', domain: [0, 100] }],
            panes: [{ xAxis: 'x:p3', yAxis: trendable ? 'y:p9' : undefined }],
            rowHeaders: [{ children: [{ children: [] }] }],
            colHeaders: [],
        },
        rows: [{ m0: 10 }, { m0: 30 }, { m0: 50, $total: true }],
        encoding: { fields: { m0: { label: 'SUM(Sales)' } } },
    } as unknown as RenderInput;
}

const item = (key: string) => palette.find((p) => p.key === key)!;
const sheetOf = (store: EditorStore) => store.getState().workbook.sheets[0];

afterEach(() => {
    useAnalyticsUi.setState({
        drag: undefined,
        zones: undefined,
        editing: undefined,
        menu: undefined,
    });
});

describe('drop targets', () => {
    it('offers Table, Pane and Cell for each measure axis', () => {
        const wb = workbook();
        const context = dropContext(wb.sheets[0], input());
        expect(context.axes).toEqual([
            expect.objectContaining({ pillId: 'p3', caption: 'SUM(Sales)', average: 20 }),
        ]);
        const targets = targetsFor(item('average'), context);
        expect(targets.map((t) => `${t.group} ${t.label}`)).toEqual([
            'SUM(Sales) Table',
            'SUM(Sales) Pane',
            'SUM(Sales) Cell',
        ]);
    });

    it('needs a continuous axis across and down for a trend line', () => {
        const wb = workbook();
        const flat = targetsFor(item('trend'), dropContext(wb.sheets[0], input()));
        expect(flat.every((t) => t.disabled)).toBe(true);
        const scatter = targetsFor(item('trend'), dropContext(wb.sheets[0], input(true)));
        expect(scatter.map((t) => [t.label, t.disabled])).toEqual([
            ['Linear', undefined],
            ['Logarithmic', undefined],
            ['Exponential', undefined],
            ['Power', undefined],
            ['Polynomial', undefined],
        ]);
    });

    it('offers subtotals only with two headers on a shelf', () => {
        const wb = workbook();
        const targets = targetsFor(item('totals'), dropContext(wb.sheets[0], input()));
        expect(targets.map((t) => [t.label, t.disabled])).toEqual([
            ['Subtotals', undefined],
            ['Column Grand Totals', undefined],
            ['Row Grand Totals', 'Needs headers on Columns'],
        ]);
    });
});

describe('commands', () => {
    it('adds Median with Quartiles as one undo step', () => {
        const store = createEditorStore(workbook());
        const context = dropContext(sheetOf(store), input());
        const command = dropCommand(
            item('medianQuartiles'),
            { kind: 'axis', pillId: 'p3', scope: 'pane' },
            context,
        )!;
        store.getState().dispatch(command);
        expect(sheetOf(store).analytics.map((a) => a.kind)).toEqual([
            'referenceLine',
            'distributionBand',
        ]);
        expect(sheetOf(store).analytics[0]).toMatchObject({
            scope: 'pane',
            axisPillId: 'p3',
            value: { source: 'measure', field: 'sales', computation: 'median' },
        });
        store.getState().undo();
        expect(sheetOf(store).analytics).toEqual([]);
    });

    it('turns subtotals on for the outer header and off again with Totals', () => {
        const store = createEditorStore(workbook());
        const context = dropContext(sheetOf(store), input());
        store
            .getState()
            .dispatch(
                dropCommand(item('totals'), { kind: 'totals', which: 'subtotals' }, context)!,
            );
        store
            .getState()
            .dispatch(
                dropCommand(item('totals'), { kind: 'totals', which: 'columnGrand' }, context)!,
            );
        expect(sheetOf(store).rows.map((pill) => Boolean(pill.subtotals))).toEqual([true, false]);
        expect(sheetOf(store).totals.columnGrandTotals).toBe(true);

        store.getState().dispatch(clearTotalsCommand(sheetOf(store)));
        expect(sheetOf(store).rows.some((pill) => pill.subtotals)).toBe(false);
        expect(sheetOf(store).totals.columnGrandTotals).toBe(false);
        // Both came off in one step
        store.getState().undo();
        expect(sheetOf(store).rows[0].subtotals).toBe(true);
        expect(sheetOf(store).totals.columnGrandTotals).toBe(true);
    });

    it('adds no undo step for an edit that changes nothing', () => {
        const store = createEditorStore(workbook());
        const context = dropContext(sheetOf(store), input());
        store
            .getState()
            .dispatch(
                dropCommand(
                    item('average'),
                    { kind: 'axis', pillId: 'p3', scope: 'table' },
                    context,
                )!,
            );
        const line = sheetOf(store).analytics[0];
        expect(store.getState().dispatch(updateItemCommand('sheet1', line, 'Average'))).toBe(false);
    });
});

function renderEditor(store: EditorStore, drawn: RenderInput = input()) {
    const Pane = () => {
        const wb = store.getState().workbook;
        return (
            <>
                <AnalyticsPane
                    sheet={wb.sheets[0]}
                    captions={pillCaptions(wb.sheets[0], wb.dataSources[0])}
                />
                <AnalyticsLayer sheet={wb.sheets[0]} dataSource={wb.dataSources[0]} input={drawn} />
            </>
        );
    };
    const view = render(
        <EditorContext.Provider value={store}>
            <Pane />
        </EditorContext.Provider>,
    );
    return () =>
        view.rerender(
            <EditorContext.Provider value={store}>
                <Pane />
            </EditorContext.Provider>,
        );
}

describe('Analytics pane', () => {
    it('adds an average line from the keyboard and lists it', () => {
        const store = createEditorStore(workbook());
        const rerender = renderEditor(store);

        fireEvent.keyDown(screen.getByTestId('analytics-average'), { key: 'Enter' });
        const zones = screen.getByTestId('analytics-drop-zones');
        expect(within(zones).getByText('SUM(Sales)')).toBeTruthy();
        // Focus moves to the first target, so Enter drops it there
        expect(document.activeElement).toBe(screen.getByTestId('analytics-target-axis:p3:table'));
        fireEvent.click(screen.getByTestId('analytics-target-axis:p3:pane'));
        rerender();

        expect(screen.queryByTestId('analytics-drop-zones')).toBeNull();
        const [line] = sheetOf(store).analytics;
        expect(line).toMatchObject({ kind: 'referenceLine', scope: 'pane' });
        expect(screen.getByTestId(`analytics-item-${line.id}`).textContent).toContain(
            'SUM(Sales) · Pane',
        );
    });

    it('cancels a keyboard drag with Escape', () => {
        const store = createEditorStore(workbook());
        renderEditor(store);
        fireEvent.keyDown(screen.getByTestId('analytics-average'), { key: 'Enter' });
        fireEvent.keyDown(screen.getByTestId('analytics-target-axis:p3:table'), { key: 'Escape' });
        expect(screen.queryByTestId('analytics-drop-zones')).toBeNull();
        expect(sheetOf(store).analytics).toEqual([]);
    });

    it('opens the dialog after dropping a constant line, and applies one edit', () => {
        const store = createEditorStore(workbook());
        const rerender = renderEditor(store);
        fireEvent.keyDown(screen.getByTestId('analytics-constant'), { key: 'Enter' });
        fireEvent.click(screen.getByTestId('analytics-target-axis:p3:table'));
        rerender();

        // Placed at a round number near the marks' average (20)
        expect(sheetOf(store).analytics[0]).toMatchObject({
            value: { source: 'constant', value: 20 },
        });
        const dialog = screen.getByTestId('analytics-dialog');
        fireEvent.change(within(dialog).getByLabelText('Value', { selector: 'input' }), {
            target: { value: '42' },
        });
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Cell' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
        rerender();

        expect(screen.queryByTestId('analytics-dialog')).toBeNull();
        expect(sheetOf(store).analytics[0]).toMatchObject({
            scope: 'cell',
            value: { source: 'constant', value: 42 },
        });
        // The edit is one step: undo goes back to the dropped line
        store.getState().undo();
        expect(sheetOf(store).analytics[0]).toMatchObject({
            scope: 'table',
            value: { source: 'constant', value: 20 },
        });
    });

    it('refuses a distribution that is not a list of numbers', () => {
        const store = createEditorStore(workbook());
        const rerender = renderEditor(store);
        fireEvent.keyDown(screen.getByTestId('analytics-distributionBand'), { key: 'Enter' });
        fireEvent.click(screen.getByTestId('analytics-target-axis:p3:table'));
        rerender();

        const dialog = screen.getByTestId('analytics-dialog');
        fireEvent.change(within(dialog).getByLabelText('Computation'), {
            target: { value: 'percentiles' },
        });
        fireEvent.change(within(dialog).getByLabelText('Percentiles'), {
            target: { value: '10, x' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
        expect(within(dialog).getByRole('alert').textContent).toMatch(/numbers/);

        fireEvent.change(within(dialog).getByLabelText('Percentiles'), {
            target: { value: '10, 90' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
        expect(sheetOf(store).analytics[0]).toMatchObject({
            distribution: { type: 'percentiles', values: [10, 90] },
        });
    });

    it('removes an item from its menu', () => {
        const store = createEditorStore(workbook());
        const rerender = renderEditor(store);
        fireEvent.keyDown(screen.getByTestId('analytics-average'), { key: 'Enter' });
        fireEvent.click(screen.getByTestId('analytics-target-axis:p3:table'));
        rerender();
        const [line] = sheetOf(store).analytics;

        fireEvent.contextMenu(screen.getByTestId(`analytics-item-${line.id}`));
        const menu = screen.getByTestId('analytics-menu');
        act(() => {
            fireEvent.click(within(menu).getByText('Remove'));
        });
        rerender();
        expect(sheetOf(store).analytics).toEqual([]);
        expect(screen.queryByTestId('analytics-menu')).toBeNull();
    });
});
