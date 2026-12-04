// The filter dialog: one tab per way of filtering (General, Wildcard, Condition, Top,
// Relative dates, Range, Special), like Tableau's. Each tab keeps its own draft, so looking
// at another tab loses nothing. OK writes the draft of the tab on screen, and the stage, as
// one undo step. Cancel and Escape write nothing.
import {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode,
} from 'react';
import {
    findField,
    type DataSource,
    type Filter,
    type FilterCondition,
    type Id,
    type Sheet,
} from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { editFilterCommand } from './commands.ts';
import { FilterDialogContext } from './dialogContext.ts';
import { FilterControl } from './FilterControl.tsx';
import {
    defaultCondition,
    filterMode,
    filterTitle,
    tabLabels,
    tabOf,
    tabsFor,
    type DialogTab,
} from './model.ts';

export function FilterDialogProvider({
    sheet,
    dataSource,
    children,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    children: ReactNode;
}) {
    const [openId, setOpenId] = useState<Id | undefined>(undefined);
    // Where focus goes back to when the dialog closes
    const returnFocus = useRef<HTMLElement | null>(null);
    const open = useCallback((filterId: Id) => {
        returnFocus.current = document.activeElement as HTMLElement | null;
        setOpenId(filterId);
    }, []);
    const close = useCallback(() => {
        setOpenId(undefined);
        returnFocus.current?.focus();
    }, []);

    // Undo can take the filter away while its dialog is open
    const filter = sheet.filters.find((f) => f.id === openId);
    return (
        <FilterDialogContext.Provider value={open}>
            {children}
            {filter ? (
                <FilterDialog
                    key={`${sheet.id}:${filter.id}`}
                    sheet={sheet}
                    dataSource={dataSource}
                    filter={filter}
                    onClose={close}
                />
            ) : null}
        </FilterDialogContext.Provider>
    );
}

// ---------------------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------------------

// A draft OK can write. Condition and Top need a field to rank by.
function complete(condition: FilterCondition): boolean {
    if (condition.kind === 'compare' || condition.kind === 'topN') return condition.by !== '';
    if (condition.kind === 'formula') return condition.formula.trim() !== '';
    return true;
}

function FilterDialog({
    sheet,
    dataSource,
    filter,
    onClose,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    filter: Filter;
    onClose(): void;
}) {
    const store = useEditorStore();
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const field = findField(dataSource, filter.field);
    const title = filterTitle(filter, dataSource);
    const mode = filterMode(filter, field);

    const tabs = useMemo(() => {
        const list = tabsFor(mode, field);
        const own = tabOf(filter.condition);
        return list.includes(own) ? list : [...list, own];
        // The tabs are fixed for the life of the dialog
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const [tab, setTab] = useState<DialogTab>(() => tabOf(filter.condition));
    const [drafts, setDrafts] = useState<Partial<Record<DialogTab, FilterCondition>>>(() =>
        // Selected marks from an action have no tab of their own: the list starts fresh
        filter.condition.kind === 'tuples' ? {} : { [tabOf(filter.condition)]: filter.condition },
    );
    const draft = drafts[tab] ?? defaultCondition(tab, dataSource);

    // "Add to context" is for filters on members, not on aggregates or table calcs
    const canContext = filter.stage === 'dimension' || filter.stage === 'context';
    const [inContext, setInContext] = useState(filter.stage === 'context');

    useEffect(() => {
        const dialog = dialogRef.current;
        if (dialog && !dialog.open) dialog.showModal();
    }, []);

    function ok() {
        if (!complete(draft)) return;
        const stage = canContext ? (inContext ? 'context' : 'dimension') : filter.stage;
        store.getState().dispatch(editFilterCommand(sheet.id, filter.id, title, draft, stage));
        onClose();
    }

    // Arrow keys move between tabs, like any tab list
    function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
        setTab(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
    }

    return (
        <dialog
            ref={dialogRef}
            className="dm-filter-dialog"
            aria-labelledby={titleId}
            data-testid="filter-dialog"
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
        >
            <form
                method="dialog"
                onSubmit={(event) => {
                    event.preventDefault();
                    ok();
                }}
            >
                <header className="dm-filter-dialog-head">
                    <h2 id={titleId}>Filter {title}</h2>
                </header>
                <div
                    className="dm-segmented dm-filter-dialog-tabs"
                    role="tablist"
                    aria-label="Filter by"
                    onKeyDown={onTabKey}
                >
                    {tabs.map((name) => (
                        <button
                            key={name}
                            type="button"
                            role="tab"
                            data-tab={name}
                            id={`${titleId}-${name}`}
                            aria-selected={tab === name}
                            aria-controls={`${titleId}-panel`}
                            tabIndex={tab === name ? 0 : -1}
                            onClick={() => setTab(name)}
                        >
                            {tabLabels[name]}
                        </button>
                    ))}
                </div>
                <div
                    className="dm-filter-dialog-body"
                    role="tabpanel"
                    id={`${titleId}-panel`}
                    aria-labelledby={`${titleId}-${tab}`}
                >
                    <FilterControl
                        sheet={sheet}
                        dataSource={dataSource}
                        filter={filter}
                        condition={draft}
                        onChange={(condition) => setDrafts((all) => ({ ...all, [tab]: condition }))}
                    />
                </div>
                <footer className="dm-filter-dialog-foot">
                    {canContext ? (
                        <label className="dm-filter-check">
                            <input
                                type="checkbox"
                                checked={inContext}
                                onChange={(event) => setInContext(event.target.checked)}
                            />
                            Add to context
                        </label>
                    ) : null}
                    <span className="dm-spacer" />
                    <button type="button" className="dm-btn" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="dm-btn is-primary" disabled={!complete(draft)}>
                        OK
                    </button>
                </footer>
            </form>
        </dialog>
    );
}
