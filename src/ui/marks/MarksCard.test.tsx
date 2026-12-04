import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { addFieldToShelf, type Workbook } from '../../spec/index.ts';
import { EditorContext } from '../context.ts';
import { DragLayer } from '../dnd/DragLayer.tsx';
import { mockDataSource, mockWorkbook } from '../mockWorkbook.ts';
import { createEditorStore, type EditorStore } from '../store/editorStore.ts';
import { useEditor } from '../context.ts';
import { MarksCard } from './MarksCard.tsx';
import { ShowMeButton } from './ShowMe.tsx';

function Card() {
    const sheet = useEditor((s) => s.workbook.sheets[0]);
    return <MarksCard sheet={sheet} dataSource={mockDataSource} />;
}

function renderWith(workbook: Workbook): EditorStore {
    const store = createEditorStore(workbook);
    render(
        <EditorContext.Provider value={store}>
            <DragLayer>
                <ShowMeButton />
                <Card />
            </DragLayer>
        </EditorContext.Provider>,
    );
    return store;
}

function salesByRegion(): Workbook {
    let wb = mockWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' }, { id: 'p1' });
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'columns' }, { id: 'p2' });
    return wb;
}

describe('MarksCard', () => {
    it('shows what Automatic picked and changes the mark type as an undo step', () => {
        const store = renderWith(salesByRegion());
        const picker = screen.getByTestId('mark-type') as HTMLSelectElement;
        expect(picker.selectedOptions[0].textContent).toBe('Automatic');
        expect(screen.getByTestId('mark-resolved')).toHaveTextContent('Bar');
        expect(picker).toHaveAccessibleDescription('Draws Bar');
        expect(picker.closest('[data-resolved]')).toHaveAttribute('data-resolved', 'bar');

        fireEvent.change(picker, { target: { value: 'circle' } });
        expect(store.getState().workbook.sheets[0].layers[0].markType).toBe('circle');
        expect(picker.closest('[data-resolved]')).toHaveAttribute('data-resolved', 'circle');
        // Only Automatic names its pick
        expect(screen.queryByTestId('mark-resolved')).toBeNull();

        act(() => store.getState().undo());
        expect(picker.value).toBe('auto');
    });

    it('shows Shape only on a shape mark', () => {
        renderWith(salesByRegion());
        expect(screen.queryByTestId('encoding-shape')).toBeNull();
        fireEvent.change(screen.getByTestId('mark-type'), { target: { value: 'shape' } });
        expect(screen.getByTestId('encoding-shape')).toBeInTheDocument();
    });

    it('gives each measure a tab, and a measure its own marks', () => {
        const wb = addFieldToShelf(salesByRegion(), 'sheet1', 'profit', { shelf: 'columns' });
        const store = renderWith(wb);
        const tabs = screen.getByRole('tablist', { name: 'Marks cards' });
        expect(
            within(tabs)
                .getAllByRole('tab')
                .map((t) => t.textContent),
        ).toEqual(['All', 'SUM(Sales)', 'SUM(Profit)']);
        fireEvent.click(within(tabs).getByRole('tab', { name: 'SUM(Profit)' }));
        expect(screen.getByText(/uses the All marks/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Give it its own marks' }));
        expect(store.getState().workbook.sheets[0].layers).toHaveLength(2);
        // Its own card has its own mark type
        fireEvent.change(screen.getByTestId('mark-type'), { target: { value: 'line' } });
        expect(store.getState().workbook.sheets[0].layers.map((l) => l.markType)).toEqual([
            'auto',
            'line',
        ]);
        // Back on All, the first card is untouched
        fireEvent.click(within(tabs).getByRole('tab', { name: 'All' }));
        expect((screen.getByTestId('mark-type') as HTMLSelectElement).value).toBe('auto');
    });
});

describe('ShowMeButton', () => {
    it('lists every chart, says why the disabled ones are, and applies a pick', () => {
        const store = renderWith(salesByRegion());
        fireEvent.click(screen.getByTestId('showme-button'));
        const panel = screen.getByTestId('showme-panel');
        const tiles = within(panel).getAllByRole('button');
        expect(tiles).toHaveLength(24);

        const scatter = within(panel).getByRole('button', { name: /Scatter plot/ });
        expect(scatter).toHaveAttribute('aria-disabled', 'true');
        expect(scatter).toHaveAccessibleDescription(/needs .*measures/);
        // A disabled chart does nothing
        fireEvent.click(scatter);
        expect(store.getState().history.past).toHaveLength(0);

        // The best pick is the bar chart already on screen: picking it adds no step
        const best = panel.querySelector<HTMLElement>('[data-best]')!;
        expect(best).toHaveAttribute('data-chart', 'horizontalBars');
        fireEvent.click(best);
        expect(store.getState().history.past).toHaveLength(0);

        fireEvent.click(screen.getByTestId('showme-button'));
        fireEvent.click(screen.getByRole('button', { name: /Text table/ }));
        expect(screen.queryByTestId('showme-panel')).toBeNull();
        expect(store.getState().lastChange).toBe('Show Me Text table');
        act(() => store.getState().undo());
        expect(store.getState().workbook.sheets[0].columns.map((p) => p.field)).toEqual(['sales']);
    });
});
