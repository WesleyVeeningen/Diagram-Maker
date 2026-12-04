import { fireEvent, render, screen, within } from '@testing-library/react';
import { addFieldToShelf, findPill, type Pill, type Workbook } from '../../spec/index.ts';
import { blankWorkbook } from '../../spec/testing.ts';
import { EditorContext } from '../context.ts';
import { ShelfPill } from '../shell/ShelfPill.tsx';
import { createEditorStore, type EditorStore } from '../store/editorStore.ts';
import { defaultCompute, sheetDimensions } from './options.ts';
import { TableCalcDialog } from './TableCalcDialog.tsx';

// Region and Segment down, Order Date (year) across, SUM(Sales) on Label
function workbook(): Workbook {
    let wb = blankWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' });
    wb = addFieldToShelf(wb, 'sheet1', 'segment', { shelf: 'rows' }, { id: 'p2' });
    wb = addFieldToShelf(wb, 'sheet1', 'order_date', { shelf: 'columns' }, { id: 'p3' });
    wb = addFieldToShelf(
        wb,
        'sheet1',
        'sales',
        { shelf: 'marks', encoding: 'label' },
        { id: 'p4' },
    );
    return wb;
}

const sheetOf = (store: EditorStore) => store.getState().workbook.sheets[0];
const salesPill = (store: EditorStore) => findPill(sheetOf(store), 'p4')!.pill;

function open(store: EditorStore) {
    const onClose = vi.fn();
    const { workbook } = store.getState();
    render(
        <EditorContext.Provider value={store}>
            <TableCalcDialog
                sheet={workbook.sheets[0]}
                pill={salesPill(store)}
                title="SUM(Sales)"
                dataSource={workbook.dataSources[0]}
                onClose={onClose}
            />
        </EditorContext.Provider>,
    );
    return onClose;
}

describe('table calc options', () => {
    it('lists the dimensions in view order, without measures', () => {
        const wb = workbook();
        const labels = sheetDimensions(wb.sheets[0], wb.dataSources[0]).map((d) => d.label);
        expect(labels).toEqual(['YEAR(Order Date)', 'Region', 'Segment']);
    });

    it('runs down when nothing is across', () => {
        let wb = blankWorkbook();
        wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' });
        expect(defaultCompute(wb.sheets[0], wb.dataSources[0])).toEqual({ using: 'tableDown' });
        expect(defaultCompute(workbook().sheets[0], workbook().dataSources[0])).toEqual({
            using: 'tableAcross',
        });
    });
});

describe('TableCalcDialog', () => {
    it('applies a rank computed along specific dimensions, restarting every region', () => {
        const store = createEditorStore(workbook());
        const onClose = open(store);

        fireEvent.change(screen.getByTestId('table-calc-type'), { target: { value: 'rank' } });
        fireEvent.click(screen.getByLabelText('Specific dimensions'));
        const dims = within(screen.getByRole('list', { name: 'Addressed dimensions' }));
        fireEvent.click(dims.getByLabelText('Region'));
        fireEvent.click(dims.getByLabelText('Segment'));
        // Restarting every needs a dimension inside it, so Segment isn't offered
        const restart = screen.getByTestId('table-calc-restart');
        expect(within(restart).queryByText('Segment')).toBeNull();
        fireEvent.change(restart, { target: { value: JSON.stringify(['region', null]) } });
        fireEvent.click(screen.getByTestId('table-calc-apply'));

        expect(salesPill(store).tableCalc).toEqual({
            quick: { type: 'rank', direction: 'desc', variant: 'competition' },
            compute: {
                using: 'specific',
                fields: [{ field: 'region' }, { field: 'segment' }],
                restartEvery: { field: 'region' },
            },
        });
        expect(store.getState().lastChange).toBe('Edit table calculation on SUM(Sales)');
        expect(onClose).toHaveBeenCalled();
    });

    it('drops "restarting every" when its dimension is unchecked', () => {
        const store = createEditorStore(workbook());
        open(store);
        fireEvent.click(screen.getByLabelText('Specific dimensions'));
        const dims = within(screen.getByRole('list', { name: 'Addressed dimensions' }));
        fireEvent.click(dims.getByLabelText('Region'));
        fireEvent.click(dims.getByLabelText('Segment'));
        fireEvent.change(screen.getByTestId('table-calc-restart'), {
            target: { value: JSON.stringify(['region', null]) },
        });
        fireEvent.click(dims.getByLabelText('Region'));
        fireEvent.click(screen.getByTestId('table-calc-apply'));
        expect(salesPill(store).tableCalc?.compute).toEqual({
            using: 'specific',
            fields: [{ field: 'segment' }],
        });
    });

    it('closes on Escape without changing anything', () => {
        const store = createEditorStore(workbook());
        const onClose = open(store);
        fireEvent.keyDown(screen.getByTestId('table-calc-dialog'), { key: 'Escape' });
        expect(onClose).toHaveBeenCalled();
        expect(salesPill(store).tableCalc).toBeUndefined();
    });
});

describe('pill menu', () => {
    function renderPill(store: EditorStore, pill: Pill) {
        const { workbook } = store.getState();
        return render(
            <EditorContext.Provider value={store}>
                <ShelfPill
                    pill={pill}
                    sheetId="sheet1"
                    dataSource={workbook.dataSources[0]}
                    place="Label"
                />
            </EditorContext.Provider>,
        );
    }

    it('applies a quick table calc and marks the pill', () => {
        const store = createEditorStore(workbook());
        const { rerender } = renderPill(store, salesPill(store));
        fireEvent.click(screen.getByTestId('pill'));
        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Running total' }));

        expect(salesPill(store).tableCalc).toEqual({
            quick: { type: 'runningTotal', aggregation: 'sum' },
            compute: { using: 'tableAcross' },
        });
        expect(store.getState().lastChange).toBe('Running total on SUM(Sales)');

        rerender(
            <EditorContext.Provider value={store}>
                <ShelfPill
                    pill={salesPill(store)}
                    sheetId="sheet1"
                    dataSource={store.getState().workbook.dataSources[0]}
                    place="Label"
                />
            </EditorContext.Provider>,
        );
        expect(screen.getByTitle('Table calculation')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('pill'));
        expect(screen.getByRole('menuitemradio', { name: 'Running total' })).toHaveAttribute(
            'aria-checked',
            'true',
        );
        fireEvent.click(screen.getByRole('menuitem', { name: 'Clear table calculation' }));
        expect(salesPill(store).tableCalc).toBeUndefined();
    });

    it('opens the dialog from "Edit table calculation…"', () => {
        const store = createEditorStore(workbook());
        renderPill(store, salesPill(store));
        fireEvent.click(screen.getByTestId('pill'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Edit table calculation…' }));
        expect(screen.queryByRole('menu')).toBeNull();
        expect(screen.getByTestId('table-calc-dialog')).toBeInTheDocument();
    });

    it('offers no table calcs on a dimension', () => {
        const store = createEditorStore(workbook());
        const region = sheetOf(store).rows[0];
        renderPill(store, region);
        fireEvent.click(screen.getByTestId('pill'));
        expect(screen.queryByRole('menuitemradio', { name: 'Running total' })).toBeNull();
    });
});
