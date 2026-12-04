// Show Me: a button in the top bar that opens every chart type for the fields in the view.
// Charts the fields can't make stay in the grid, dimmed, and say what they need. Picking
// one rebuilds the sheet as one undoable step.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { BEST_BONUS, charts, suggest, type Suggestion } from '../../showme/index.ts';
import type { DataSource, Sheet } from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { activeSheet, sheetSource } from '../lookups.ts';
import { showMeCommand } from './commands.ts';
import { Glyph } from './Glyph.tsx';
import { chartGlyphs } from './glyphs.tsx';

// Tiles per row: arrow keys move by this much up and down
const COLUMNS = 4;

// Tiles keep Show Me's definition order (tables, maps, bars, lines, …), so a chart never
// moves when the view changes
const chartOrder = new Map(charts.map((chart, index) => [chart.id, index]));

// What the footer says about a chart
function describeChart(suggestion: Suggestion): string {
    if (!suggestion.enabled) return `${suggestion.label}: ${suggestion.reason}`;
    const best = suggestion.score >= BEST_BONUS ? ' Best pick for these fields.' : '';
    return `${suggestion.label}: ${suggestion.reason}.${best}`;
}

function ShowMePanel({
    sheet,
    dataSource,
    animated,
    onClose,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    animated: boolean;
    onClose(restoreFocus: boolean): void;
}) {
    const store = useEditorStore();
    const gridRef = useRef<HTMLDivElement>(null);
    const footerId = useId();
    // The fields in the view are the selection: the data pane has no field selection yet
    const suggestions = useMemo(
        () => suggest([], sheet, dataSource.fields),
        [sheet, dataSource.fields],
    );
    const ordered = useMemo(
        () =>
            [...suggestions].sort(
                (a, b) => (chartOrder.get(a.chart) ?? 0) - (chartOrder.get(b.chart) ?? 0),
            ),
        [suggestions],
    );
    const best = suggestions.find((s) => s.score >= BEST_BONUS);
    const [pointed, setPointed] = useState<Suggestion | undefined>();
    const shown = pointed ?? best;

    // Focus the best pick (or the first chart) when the panel opens
    useEffect(() => {
        const start = best ?? ordered[0];
        gridRef.current?.querySelector<HTMLElement>(`[data-chart="${start.chart}"]`)?.focus();
        // Only when it opens
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function apply(suggestion: Suggestion) {
        if (!suggestion.enabled) return;
        store.getState().dispatch(showMeCommand(sheet.id, suggestion));
        onClose(true);
    }

    // Arrow keys walk the grid, Escape closes
    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Escape') {
            event.preventDefault();
            onClose(true);
            return;
        }
        const steps: Record<string, number> = {
            ArrowRight: 1,
            ArrowLeft: -1,
            ArrowDown: COLUMNS,
            ArrowUp: -COLUMNS,
        };
        const step = steps[event.key];
        if (!step) return;
        event.preventDefault();
        const tiles = [...gridRef.current!.querySelectorAll<HTMLElement>('[data-chart]')];
        const at = tiles.indexOf(document.activeElement as HTMLElement);
        const next = tiles[Math.min(tiles.length - 1, Math.max(0, at + step))];
        next?.focus();
    }

    return (
        <div
            className={animated ? 'dm-showme is-animated' : 'dm-showme'}
            role="dialog"
            aria-label="Show Me"
            data-testid="showme-panel"
            onKeyDown={onKeyDown}
        >
            <div className="dm-showme-head">
                <h2 className="dm-caps">Show Me</h2>
                <span className="dm-showme-hint">for the fields in the view</span>
            </div>
            <div
                ref={gridRef}
                className="dm-showme-grid"
                role="group"
                aria-label="Chart types"
                onPointerLeave={() => setPointed(undefined)}
            >
                {ordered.map((suggestion) => (
                    <button
                        key={suggestion.chart}
                        type="button"
                        className="dm-showme-tile"
                        data-chart={suggestion.chart}
                        data-best={suggestion === best ? '' : undefined}
                        aria-disabled={!suggestion.enabled}
                        aria-describedby={pointed === suggestion ? footerId : undefined}
                        aria-description={suggestion.enabled ? undefined : suggestion.reason}
                        onPointerEnter={() => setPointed(suggestion)}
                        onFocus={() => setPointed(suggestion)}
                        onClick={() => apply(suggestion)}
                    >
                        <Glyph size={20}>{chartGlyphs[suggestion.chart]}</Glyph>
                        <span>{suggestion.label}</span>
                    </button>
                ))}
            </div>
            <p className="dm-showme-foot" id={footerId} aria-live="polite">
                {shown ? describeChart(shown) : 'Put fields on the shelves to see what they make.'}
            </p>
        </div>
    );
}

export function ShowMeButton() {
    const workbook = useEditor((s) => s.workbook);
    const activeId = useEditor((s) => s.activeId);
    const [open, setOpen] = useState(false);
    // Opened with the pointer pops in; opened with the keyboard just appears
    const [animated, setAnimated] = useState(false);
    const wrapRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const sheet = activeSheet(workbook, activeId);
    const dataSource = sheet ? sheetSource(workbook, sheet) : undefined;

    // A click anywhere else closes the panel
    useEffect(() => {
        if (!open) return;
        function onPointerDown(event: PointerEvent) {
            if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
        }
        window.addEventListener('pointerdown', onPointerDown);
        return () => window.removeEventListener('pointerdown', onPointerDown);
    }, [open]);

    function close(restoreFocus: boolean) {
        setOpen(false);
        if (restoreFocus) buttonRef.current?.focus();
    }

    return (
        <div className="dm-showme-wrap" ref={wrapRef}>
            <button
                ref={buttonRef}
                type="button"
                className="dm-btn"
                aria-expanded={open}
                aria-haspopup="dialog"
                disabled={!sheet || !dataSource}
                onClick={(event) => {
                    setAnimated(event.detail > 0);
                    setOpen(!open);
                }}
                data-testid="showme-button"
            >
                <Glyph>{chartGlyphs.sideBySideBars}</Glyph>
                Show Me
            </button>
            {open && sheet && dataSource ? (
                <ShowMePanel
                    sheet={sheet}
                    dataSource={dataSource}
                    animated={animated}
                    onClose={close}
                />
            ) : null}
        </div>
    );
}
