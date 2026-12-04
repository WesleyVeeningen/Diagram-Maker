import { act, fireEvent, render, screen } from '@testing-library/react';
import { addCalculatedField, type Workbook } from '../../spec/index.ts';
import { blankWorkbook } from '../../spec/testing.ts';
import { EditorContext } from '../context.ts';
import { createEditorStore, type EditorStore } from '../store/editorStore.ts';
import { CalcEditorDialog } from './CalcEditorDialog.tsx';

const orders = (wb: Workbook) => wb.dataSources.find((ds) => ds.id === 'orders')!;

function open(store: EditorStore, fieldId?: string) {
    const onClose = vi.fn();
    const dataSource = orders(store.getState().workbook);
    const field = dataSource.fields.find((f) => f.id === fieldId);
    render(
        <EditorContext.Provider value={store}>
            <CalcEditorDialog
                dataSource={dataSource}
                field={field?.source === 'calc' ? field : undefined}
                onClose={onClose}
            />
        </EditorContext.Provider>,
    );
    return onClose;
}

function type(formula: string) {
    const textarea = screen.getByTestId('calc-formula') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: formula, selectionStart: formula.length } });
}

describe('CalcEditorDialog', () => {
    it('creates a calc through one store command', () => {
        const store = createEditorStore(blankWorkbook());
        const onClose = open(store);
        fireEvent.change(screen.getByTestId('calc-name'), { target: { value: 'Profit Ratio' } });
        type('SUM([Profit]) / SUM([Sales])');
        expect(screen.getByTestId('calc-status')).toHaveTextContent(
            'Valid · aggregate float measure',
        );

        fireEvent.click(screen.getByTestId('calc-save'));
        const field = orders(store.getState().workbook).fields.find(
            (f) => f.name === 'Profit Ratio',
        );
        expect(field).toMatchObject({ source: 'calc', role: 'measure', defaultAggregation: 'agg' });
        expect(store.getState().lastChange).toBe('Create Profit Ratio');
        expect(onClose).toHaveBeenCalled();
    });

    it('shows inline errors and blocks saving', () => {
        const store = createEditorStore(blankWorkbook());
        open(store);
        type('SUM([Profit]) / [Sales]');
        expect(screen.getByTestId('calc-errors')).toHaveTextContent(
            "Cannot mix aggregate and non-aggregate values in '/'.",
        );
        expect(screen.getByTestId('calc-status')).toHaveTextContent('1 problem');
        expect(screen.getByTestId('calc-save')).toBeDisabled();
        expect(screen.getByTestId('calc-formula')).toHaveAttribute('aria-invalid', 'true');
        // The span is underlined in the highlighted copy
        expect(document.querySelector('.dm-formula-layer .is-error')).not.toBeNull();
    });

    it('refuses a name that is taken', () => {
        const store = createEditorStore(blankWorkbook());
        open(store);
        fireEvent.change(screen.getByTestId('calc-name'), { target: { value: 'Sales' } });
        type('1');
        expect(screen.getByText('A field called “Sales” already exists.')).toBeInTheDocument();
        expect(screen.getByTestId('calc-save')).toBeDisabled();
    });

    it('offers completions and accepts one with Enter', () => {
        const store = createEditorStore(blankWorkbook());
        open(store);
        type('SU');
        expect(screen.getByTestId('calc-completions')).toHaveTextContent('SUM');
        fireEvent.keyDown(screen.getByTestId('calc-formula'), { key: 'Enter' });
        expect(screen.getByTestId('calc-formula')).toHaveValue('SUM(');
    });

    it('edits an existing calc', () => {
        const store = createEditorStore(
            addCalculatedField(blankWorkbook(), 'orders', {
                id: 'margin',
                name: 'Margin',
                formula: '[Profit]',
                dataType: 'float',
                role: 'measure',
            }),
        );
        open(store, 'margin');
        expect(screen.getByRole('heading')).toHaveTextContent('Edit calculated field');
        expect(screen.getByTestId('calc-formula')).toHaveValue('[Profit]');
        type('[Profit] * 2');
        act(() => fireEvent.click(screen.getByTestId('calc-save')));
        const field = orders(store.getState().workbook).fields.find((f) => f.id === 'margin');
        expect(field).toMatchObject({ formula: '[Profit] * 2', name: 'Margin' });
    });

    it('closes on Escape without changing anything', () => {
        const store = createEditorStore(blankWorkbook());
        const before = store.getState().workbook;
        const onClose = open(store);
        fireEvent.keyDown(screen.getByTestId('calc-name'), { key: 'Escape' });
        expect(onClose).toHaveBeenCalled();
        expect(store.getState().workbook).toBe(before);
    });
});
