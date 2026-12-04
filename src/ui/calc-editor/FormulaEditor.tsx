// The formula box: a plain textarea over a highlighted copy of the same text. The textarea
// keeps native editing (selection, undo, IME, screen readers); its text is transparent so
// the coloured layer below shows through. Both use the same font, padding and wrapping.
//
// Autocomplete opens while typing and follows the caret. ↑ ↓ move, Enter or Tab accept,
// Escape closes, Ctrl+Space opens it again. The list never animates: it is keyboard-driven
// and appears many times a minute.
import {
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode,
    type RefObject,
} from 'react';
import type { Diagnostic } from '../../calc/index.ts';
import { applyCompletion, completionsAt, type Completion, type CompletionEnv } from './complete.ts';
import { highlight } from './highlight.ts';

interface FormulaEditorProps {
    value: string;
    onChange(value: string): void;
    diagnostics: Diagnostic[];
    env: CompletionEnv;
    // Mod+Enter
    onSubmit(): void;
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    labelledBy: string;
    describedBy?: string;
}

const kindLabels: Record<Completion['kind'], string> = {
    function: 'f',
    field: '#',
    parameter: '$',
    keyword: 'k',
};

// The highlighted text, with a zero-width marker at the caret (to place the list) and at
// errors that have no width (like "expected an expression" at the very end)
function layerContent(value: string, diagnostics: Diagnostic[], caret: number): ReactNode[] {
    const points = diagnostics
        .filter((d) => d.severity === 'error' && d.to <= d.from)
        .map((d) => Math.min(d.from, value.length));
    const markers = new Map<number, ReactNode[]>();
    const mark = (at: number, node: ReactNode) =>
        markers.set(at, [...(markers.get(at) ?? []), node]);
    points.forEach((at, i) => mark(at, <span key={`p${i}`} className="dm-formula-point" />));
    mark(caret, <span key="caret" data-caret="" />);

    const cuts = [...markers.keys()];
    const out: ReactNode[] = [];
    for (const segment of highlight(value, diagnostics)) {
        const bounds = [
            segment.from,
            ...cuts.filter((cut) => cut > segment.from && cut < segment.to).sort((a, b) => a - b),
            segment.to,
        ];
        for (let i = 0; i < bounds.length - 1; i++) {
            const from = bounds[i];
            out.push(...(markers.get(from) ?? []));
            markers.delete(from);
            const classes = [`dm-tok-${segment.kind}`];
            if (segment.error) classes.push('is-error');
            out.push(
                <span key={`${from}`} className={classes.join(' ')}>
                    {value.slice(from, bounds[i + 1])}
                </span>,
            );
        }
    }
    for (const nodes of markers.values()) out.push(...nodes);
    return out;
}

export function FormulaEditor(props: FormulaEditorProps) {
    const { value, onChange, diagnostics, env, onSubmit, textareaRef } = props;
    const layerRef = useRef<HTMLPreElement>(null);
    const listId = useId();
    const [caret, setCaret] = useState(value.length);
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const [anchor, setAnchor] = useState({ left: 0, top: 0 });
    // Where the caret goes after a completion changed the text
    const pendingCaret = useRef<number | null>(null);

    const list = useMemo(
        () => (open ? completionsAt(value, caret, env) : null),
        [open, value, caret, env],
    );
    const activeIndex = list ? Math.min(active, list.items.length - 1) : 0;
    const activeItem = list?.items[activeIndex];

    // Put the caret back after a completion, and place the list under the caret
    useLayoutEffect(() => {
        const textarea = textareaRef.current;
        if (textarea && pendingCaret.current !== null) {
            textarea.setSelectionRange(pendingCaret.current, pendingCaret.current);
            pendingCaret.current = null;
        }
        const layer = layerRef.current;
        const marker = layer?.querySelector<HTMLElement>('[data-caret]');
        if (layer && marker) {
            const lineHeight = parseFloat(getComputedStyle(layer).lineHeight) || 18;
            const left = Math.min(marker.offsetLeft - layer.scrollLeft, layer.clientWidth - 280);
            const top = marker.offsetTop - layer.scrollTop + lineHeight;
            // Only a real move sets state
            setAnchor((old) => (old.left === left && old.top === top ? old : { left, top }));
        }
    }, [value, caret, open, diagnostics, textareaRef]);

    // Keep the list's active row in view
    useLayoutEffect(() => {
        if (!activeItem) return;
        document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
    }, [activeItem, activeIndex, listId]);

    function syncCaret() {
        const textarea = textareaRef.current;
        if (textarea) setCaret(textarea.selectionStart);
    }

    function accept(item: Completion) {
        if (!list) return;
        const next = applyCompletion(value, list, item);
        pendingCaret.current = next.caret;
        onChange(next.text);
        setCaret(next.caret);
        // After [ or ( the next thing is usually another name: keep offering
        setOpen(item.insert.endsWith('['));
        setActive(0);
    }

    function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        const mod = event.metaKey || event.ctrlKey;
        if (mod && event.key === 'Enter') {
            event.preventDefault();
            onSubmit();
            return;
        }
        if (event.ctrlKey && event.key === ' ') {
            event.preventDefault();
            setOpen(true);
            setActive(0);
            return;
        }
        if (list && list.items.length > 0) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setActive((activeIndex + step + list.items.length) % list.items.length);
                return;
            }
            if ((event.key === 'Enter' || event.key === 'Tab') && activeItem) {
                event.preventDefault();
                accept(activeItem);
                return;
            }
            if (event.key === 'Escape') {
                // Close the list, not the dialog
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
                return;
            }
        }
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
            setOpen(false);
        }
    }

    const showList = list !== null && list.items.length > 0;

    return (
        <div className="dm-formula">
            <pre ref={layerRef} className="dm-formula-layer" aria-hidden="true">
                {layerContent(value, diagnostics, caret)}
                {/* A trailing newline in a textarea still takes a line */}
                {'\n'}
            </pre>
            <textarea
                ref={textareaRef}
                className="dm-formula-input"
                value={value}
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                aria-labelledby={props.labelledBy}
                aria-describedby={props.describedBy}
                aria-invalid={diagnostics.some((d) => d.severity === 'error')}
                aria-autocomplete="list"
                aria-controls={showList ? listId : undefined}
                aria-expanded={showList}
                aria-activedescendant={showList ? `${listId}-${activeIndex}` : undefined}
                data-testid="calc-formula"
                onChange={(event) => {
                    onChange(event.target.value);
                    setCaret(event.target.selectionStart);
                    setOpen(true);
                    setActive(0);
                }}
                onSelect={syncCaret}
                onKeyDown={onKeyDown}
                onPointerDown={() => setOpen(false)}
                onBlur={() => setOpen(false)}
                onScroll={(event) => {
                    const layer = layerRef.current;
                    if (layer) {
                        layer.scrollTop = event.currentTarget.scrollTop;
                        layer.scrollLeft = event.currentTarget.scrollLeft;
                    }
                }}
            />
            {showList ? (
                <div
                    className="dm-complete"
                    style={{ left: Math.max(anchor.left, 0), top: anchor.top }}
                >
                    <ul
                        id={listId}
                        role="listbox"
                        aria-label="Suggestions"
                        className="dm-complete-list"
                        data-testid="calc-completions"
                    >
                        {list.items.map((item, index) => (
                            <li
                                key={`${item.kind}:${item.label}`}
                                id={`${listId}-${index}`}
                                role="option"
                                aria-selected={index === activeIndex}
                                className="dm-complete-item"
                                // Keep focus in the textarea
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => accept(item)}
                                onPointerMove={() => index !== activeIndex && setActive(index)}
                            >
                                <span
                                    className={`dm-complete-kind is-${item.kind}`}
                                    aria-hidden="true"
                                >
                                    {kindLabels[item.kind]}
                                </span>
                                <span className="dm-complete-label">{item.label}</span>
                                {item.kind === 'function' ? null : (
                                    <span className="dm-complete-detail">{item.detail}</span>
                                )}
                            </li>
                        ))}
                    </ul>
                    {activeItem?.kind === 'function' ? (
                        <div className="dm-complete-doc">
                            {activeItem.detail.split('  ').map((signature) => (
                                <code key={signature}>{signature}</code>
                            ))}
                            <p>{activeItem.description}</p>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
