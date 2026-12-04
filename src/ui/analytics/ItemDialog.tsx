// The edit dialog for an analytics item, and the one for Totals. The draft is edited in
// place and applied as one command on OK, so a whole edit is one undo step. The spec
// schema checks the draft before it is applied.
//
// Same modal as the table calc dialog: centred, scales in, Escape or Cancel closes, focus
// stays inside and goes back to where it was afterwards.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
    analyticsItemSchema,
    resolvePill,
    setTotals,
    type AnalyticsItem,
    type AnalyticsValue,
    type DataSource,
    type Sheet,
    type Totals,
} from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { itemLabel, scopeLabels, trendLabels, type TrendType } from './catalog.ts';
import { pillCaptions, subtotalsCommand, updateItemCommand } from './commands.ts';
import '../calc-editor/calc-editor.css';
import './analytics.css';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled)';

type Measure = Extract<AnalyticsValue, { source: 'measure' }>;
type Label = Extract<AnalyticsItem, { kind: 'referenceLine' }>['label'];
type Distribution = Extract<AnalyticsItem, { kind: 'distributionBand' }>['distribution'];

const computations: [Measure['computation'], string][] = [
    ['total', 'Total'],
    ['sum', 'Sum'],
    ['min', 'Minimum'],
    ['max', 'Maximum'],
    ['avg', 'Average'],
    ['median', 'Median'],
];

function Modal({
    title,
    of,
    testId,
    error,
    onApply,
    onClose,
    children,
}: {
    title: string;
    of?: string;
    testId: string;
    error?: string;
    onApply(): void;
    onClose(): void;
    children: ReactNode;
}) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();

    useEffect(() => {
        const opener = document.activeElement as HTMLElement | null;
        dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
        return () => opener?.focus?.();
    }, []);

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        // The editor's window shortcuts don't fire behind the dialog
        event.stopPropagation();
        if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
        } else if (event.key === 'Tab') {
            const nodes = [...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        }
    }

    return createPortal(
        <div
            className="dm-dialog-backdrop"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                ref={dialogRef}
                className="dm-dialog dm-an-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid={testId}
                onKeyDown={onKeyDown}
            >
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        onApply();
                    }}
                >
                    <header className="dm-dialog-head">
                        <h2 id={titleId} className="dm-dialog-title">
                            {title} {of ? <span className="dm-an-of">{of}</span> : null}
                        </h2>
                        <button
                            type="button"
                            className="dm-btn is-icon"
                            aria-label="Close"
                            onClick={onClose}
                        >
                            <Icon name="close" />
                        </button>
                    </header>
                    <div className="dm-an-body">{children}</div>
                    <footer className="dm-dialog-foot">
                        {error ? (
                            <p className="dm-an-error" role="alert">
                                {error}
                            </p>
                        ) : (
                            <span className="dm-an-spacer" />
                        )}
                        <button type="button" className="dm-btn" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="dm-btn is-primary">
                            OK
                        </button>
                    </footer>
                </form>
            </div>
        </div>,
        document.body,
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="dm-an-field">
            <span className="dm-an-label">{label}</span>
            {children}
        </label>
    );
}

function ScopeField({
    scope,
    onChange,
}: {
    scope: 'table' | 'pane' | 'cell';
    onChange(scope: 'table' | 'pane' | 'cell'): void;
}) {
    return (
        <fieldset className="dm-an-section">
            <legend className="dm-an-label">Scope</legend>
            <div className="dm-segmented" role="radiogroup" aria-label="Scope">
                {(['table', 'pane', 'cell'] as const).map((option) => (
                    <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={scope === option}
                        onClick={() => onChange(option)}
                    >
                        {scopeLabels[option]}
                    </button>
                ))}
            </div>
        </fieldset>
    );
}

// A line's value: a computation on the axis measure, a constant, or a parameter
function ValueField({
    label,
    value,
    measure,
    onChange,
}: {
    label: string;
    value: AnalyticsValue;
    measure: { field: string; aggregation: Measure['aggregation'] };
    onChange(value: AnalyticsValue): void;
}) {
    const parameters = useEditor((s) => s.workbook.parameters).filter(
        (p) => p.dataType === 'integer' || p.dataType === 'float',
    );
    const [constantText, setConstantText] = useState(
        value.source === 'constant' ? String(value.value) : '',
    );
    const choice =
        value.source === 'measure'
            ? value.computation
            : value.source === 'constant'
              ? 'constant'
              : 'parameter';

    function choose(next: string) {
        if (next === 'constant') {
            const number = Number(constantText);
            onChange({ source: 'constant', value: Number.isFinite(number) ? number : 0 });
        } else if (next === 'parameter') {
            if (parameters[0]) onChange({ source: 'parameter', parameter: parameters[0].id });
        } else {
            const base = value.source === 'measure' ? value : measure;
            onChange({
                source: 'measure',
                field: base.field,
                aggregation: base.aggregation,
                computation: next as Measure['computation'],
            });
        }
    }

    return (
        <div className="dm-an-row2">
            <Field label={label}>
                <select value={choice} onChange={(event) => choose(event.target.value)}>
                    {computations.map(([key, name]) => (
                        <option key={key} value={key}>
                            {name}
                        </option>
                    ))}
                    <option value="constant">Constant</option>
                    {parameters.length > 0 ? <option value="parameter">Parameter</option> : null}
                </select>
            </Field>
            {value.source === 'constant' ? (
                <Field label="Value">
                    <input
                        type="number"
                        step="any"
                        value={constantText}
                        onChange={(event) => {
                            setConstantText(event.target.value);
                            const number = Number(event.target.value);
                            if (event.target.value !== '' && Number.isFinite(number))
                                onChange({ source: 'constant', value: number });
                        }}
                    />
                </Field>
            ) : value.source === 'parameter' ? (
                <Field label="Parameter">
                    <select
                        value={value.parameter}
                        onChange={(event) =>
                            onChange({ source: 'parameter', parameter: event.target.value })
                        }
                    >
                        {parameters.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name}
                            </option>
                        ))}
                    </select>
                </Field>
            ) : (
                <span />
            )}
        </div>
    );
}

function LabelField({ label, onChange }: { label: Label; onChange(label: Label): void }) {
    return (
        <div className="dm-an-row2">
            <Field label="Label">
                <select
                    value={label.mode}
                    onChange={(event) => {
                        const mode = event.target.value as Label['mode'];
                        onChange(
                            mode === 'custom' ? { mode, text: '<Computation>: <Value>' } : { mode },
                        );
                    }}
                >
                    <option value="none">None</option>
                    <option value="value">Value</option>
                    <option value="computation">Computation</option>
                    <option value="custom">Custom</option>
                </select>
            </Field>
            {label.mode === 'custom' ? (
                <Field label="Text">
                    <input
                        type="text"
                        value={label.text}
                        aria-describedby="dm-an-tokens"
                        onChange={(event) => onChange({ mode: 'custom', text: event.target.value })}
                    />
                </Field>
            ) : (
                <span />
            )}
        </div>
    );
}

// "60, 80" → [60, 80]; null when a value isn't a number
function parseList(text: string): number[] | null {
    const parts = text
        .split(/[,;\s]+/)
        .map((part) => part.trim())
        .filter(Boolean);
    const numbers = parts.map(Number);
    return numbers.length > 0 && numbers.every(Number.isFinite) ? numbers : null;
}

function DistributionField({
    distribution,
    measure,
    onChange,
}: {
    distribution: Distribution;
    measure: { field: string; aggregation: Measure['aggregation'] };
    onChange(distribution: Distribution | null): void;
}) {
    const listOf = (d: Distribution) =>
        d.type === 'percentages' || d.type === 'percentiles'
            ? d.values.join(', ')
            : d.type === 'stdDev'
              ? d.factors.join(', ')
              : '';
    const [text, setText] = useState(listOf(distribution));

    function setType(type: Distribution['type']) {
        const next: Distribution =
            type === 'percentages'
                ? {
                      type,
                      values: [60, 80],
                      of: { source: 'measure', ...measure, computation: 'avg' },
                  }
                : type === 'percentiles'
                  ? { type, values: [25, 75] }
                  : type === 'quantiles'
                    ? { type, tiles: 4 }
                    : { type, factors: [-1, 1], sample: true };
        setText(listOf(next));
        onChange(next);
    }

    function setValues(value: string) {
        setText(value);
        const list = parseList(value);
        if (!list) return onChange(null);
        if (distribution.type === 'percentages') onChange({ ...distribution, values: list });
        else if (distribution.type === 'percentiles') onChange({ ...distribution, values: list });
        else if (distribution.type === 'stdDev') onChange({ ...distribution, factors: list });
    }

    const listLabel =
        distribution.type === 'percentages'
            ? 'Percentages'
            : distribution.type === 'percentiles'
              ? 'Percentiles'
              : 'Factors';

    return (
        <>
            <div className="dm-an-row2">
                <Field label="Computation">
                    <select
                        value={distribution.type}
                        onChange={(event) => setType(event.target.value as Distribution['type'])}
                    >
                        <option value="percentages">Percentages</option>
                        <option value="percentiles">Percentiles</option>
                        <option value="quantiles">Quantiles</option>
                        <option value="stdDev">Standard deviation</option>
                    </select>
                </Field>
                {distribution.type === 'quantiles' ? (
                    <Field label="Tiles">
                        <input
                            type="number"
                            min={3}
                            max={10}
                            value={distribution.tiles}
                            onChange={(event) =>
                                onChange({ ...distribution, tiles: Number(event.target.value) })
                            }
                        />
                    </Field>
                ) : (
                    <Field label={listLabel}>
                        <input
                            type="text"
                            inputMode="decimal"
                            value={text}
                            onChange={(event) => setValues(event.target.value)}
                        />
                    </Field>
                )}
            </div>
            {distribution.type === 'percentages' ? (
                <ValueField
                    label="Percent of"
                    value={distribution.of}
                    measure={measure}
                    onChange={(of) => onChange({ ...distribution, of })}
                />
            ) : null}
            {distribution.type === 'stdDev' ? (
                <label className="dm-an-check">
                    <input
                        type="checkbox"
                        checked={distribution.sample}
                        onChange={(event) =>
                            onChange({ ...distribution, sample: event.target.checked })
                        }
                    />
                    Sample (n − 1), not population
                </label>
            ) : null}
        </>
    );
}

function Check({
    checked,
    label,
    onChange,
}: {
    checked: boolean;
    label: string;
    onChange(checked: boolean): void;
}) {
    return (
        <label className="dm-an-check">
            <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
            {label}
        </label>
    );
}

export function ItemDialog({
    sheet,
    dataSource,
    item,
    onClose,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    item: AnalyticsItem;
    onClose(): void;
}) {
    const store = useEditorStore();
    const [draft, setDraft] = useState<AnalyticsItem>(item);
    // A field with text that isn't a valid list yet
    const [invalid, setInvalid] = useState(false);
    const [error, setError] = useState<string>();

    const axisPill =
        'axisPillId' in draft
            ? [...sheet.rows, ...sheet.columns].find((pill) => pill.id === draft.axisPillId)
            : undefined;
    const resolved = axisPill ? resolvePill(axisPill, dataSource) : undefined;
    const measure = {
        field: axisPill?.field ?? '',
        aggregation: (resolved?.aggregation ?? 'sum') as Measure['aggregation'],
    };
    const captions = pillCaptions(sheet, dataSource);

    function apply() {
        if (invalid) {
            setError('Enter numbers separated by commas');
            return;
        }
        const parsed = analyticsItemSchema.safeParse(draft);
        if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? 'Check the values');
            return;
        }
        store.getState().dispatch(updateItemCommand(sheet.id, parsed.data, itemLabel(draft)));
        onClose();
    }

    const update = (changes: Partial<AnalyticsItem>) =>
        setDraft((current) => ({ ...current, ...changes }) as AnalyticsItem);

    let body: ReactNode = null;
    if (draft.kind === 'referenceLine') {
        const averageOrMedian =
            draft.value.source === 'measure' &&
            (draft.value.computation === 'avg' || draft.value.computation === 'median');
        body = (
            <>
                <ScopeField scope={draft.scope} onChange={(scope) => update({ scope })} />
                <ValueField
                    label="Value"
                    value={draft.value}
                    measure={measure}
                    onChange={(value) => update({ value })}
                />
                <LabelField label={draft.label} onChange={(label) => update({ label })} />
                {averageOrMedian ? (
                    <div className="dm-an-row2">
                        <Field label="Confidence interval">
                            <select
                                value={draft.confidence ?? ''}
                                onChange={(event) => {
                                    const confidence = event.target.value
                                        ? Number(event.target.value)
                                        : undefined;
                                    setDraft((current) => {
                                        const next = { ...current } as typeof draft;
                                        if (confidence) next.confidence = confidence;
                                        else delete next.confidence;
                                        return next;
                                    });
                                }}
                            >
                                <option value="">None</option>
                                <option value="0.9">90%</option>
                                <option value="0.95">95%</option>
                                <option value="0.99">99%</option>
                            </select>
                        </Field>
                        <span />
                    </div>
                ) : null}
            </>
        );
    } else if (draft.kind === 'referenceBand') {
        body = (
            <>
                <ScopeField scope={draft.scope} onChange={(scope) => update({ scope })} />
                <ValueField
                    label="Band from"
                    value={draft.from}
                    measure={measure}
                    onChange={(from) => update({ from })}
                />
                <ValueField
                    label="Band to"
                    value={draft.to}
                    measure={measure}
                    onChange={(to) => update({ to })}
                />
                <LabelField label={draft.label} onChange={(label) => update({ label })} />
            </>
        );
    } else if (draft.kind === 'distributionBand') {
        body = (
            <>
                <ScopeField scope={draft.scope} onChange={(scope) => update({ scope })} />
                <DistributionField
                    distribution={draft.distribution}
                    measure={measure}
                    onChange={(distribution) => {
                        setInvalid(distribution === null);
                        setError(undefined);
                        if (distribution) update({ distribution });
                    }}
                />
                <Check
                    checked={draft.symmetric}
                    label="Symmetric shading, darkest in the middle"
                    onChange={(symmetric) => update({ symmetric })}
                />
                <LabelField label={draft.label} onChange={(label) => update({ label })} />
            </>
        );
    } else if (draft.kind === 'trendLine') {
        const model = draft.model;
        body = (
            <>
                <div className="dm-an-row2">
                    <Field label="Model">
                        <select
                            value={model.type}
                            onChange={(event) => {
                                const type = event.target.value as TrendType;
                                update({
                                    model: type === 'polynomial' ? { type, degree: 3 } : { type },
                                });
                            }}
                        >
                            {(Object.keys(trendLabels) as TrendType[]).map((type) => (
                                <option key={type} value={type}>
                                    {trendLabels[type]}
                                </option>
                            ))}
                        </select>
                    </Field>
                    {model.type === 'polynomial' ? (
                        <Field label="Degree">
                            <input
                                type="number"
                                min={2}
                                max={8}
                                value={model.degree}
                                onChange={(event) =>
                                    update({
                                        model: {
                                            type: 'polynomial',
                                            degree: Number(event.target.value),
                                        },
                                    })
                                }
                            />
                        </Field>
                    ) : (
                        <span />
                    )}
                </div>
                <Check
                    checked={draft.perColor}
                    label="A trend line per colour"
                    onChange={(perColor) => update({ perColor })}
                />
                <Check
                    checked={draft.confidenceBands}
                    label="Show 95% confidence bands"
                    onChange={(confidenceBands) => update({ confidenceBands })}
                />
                <Check
                    checked={draft.forceZeroIntercept}
                    label="Force the y-intercept to zero"
                    onChange={(forceZeroIntercept) => update({ forceZeroIntercept })}
                />
                {model.type !== 'linear' && model.type !== 'polynomial' ? (
                    <p className="dm-an-note">
                        Marks at zero or below are left out of a{' '}
                        {trendLabels[model.type].toLowerCase()} fit.
                    </p>
                ) : null}
            </>
        );
    }

    return (
        <Modal
            title={itemLabel(draft)}
            of={axisPill ? captions[axisPill.id] : undefined}
            testId="analytics-dialog"
            error={error}
            onApply={apply}
            onClose={onClose}
        >
            {body}
            {'label' in draft && draft.label.mode === 'custom' ? (
                <p className="dm-an-note" id="dm-an-tokens">
                    {'<Value>'} and {'<Computation>'} are replaced by the line’s value and what it
                    computes.
                </p>
            ) : null}
        </Modal>
    );
}

// Grand totals, their place and how they total, and subtotals
export function TotalsDialog({
    sheet,
    dataSource,
    onClose,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    onClose(): void;
}) {
    const store = useEditorStore();
    const [totals, setDraft] = useState<Totals>(sheet.totals);
    const headerPills = (shelf: Sheet['rows']) => {
        const discrete = shelf.filter((pill) => resolvePill(pill, dataSource)?.kind === 'discrete');
        return discrete.slice(0, -1).map((pill) => pill.id);
    };
    const subtotalPills = [...headerPills(sheet.rows), ...headerPills(sheet.columns)];
    const [subtotals, setSubtotals] = useState(
        [...sheet.rows, ...sheet.columns].some((pill) => pill.subtotals),
    );
    const set = (changes: Partial<Totals>) => setDraft((current) => ({ ...current, ...changes }));

    function apply() {
        const allPills = [...sheet.rows, ...sheet.columns].map((pill) => pill.id);
        store.getState().dispatch({
            label: 'Edit totals',
            apply: (workbook) =>
                subtotalsCommand(sheet.id, subtotals, subtotals ? subtotalPills : allPills).apply(
                    setTotals(workbook, sheet.id, totals),
                ),
        });
        onClose();
    }

    return (
        <Modal title="Totals" testId="totals-dialog" onApply={apply} onClose={onClose}>
            <div className="dm-an-row2">
                <Check
                    checked={totals.columnGrandTotals}
                    label="Column grand totals"
                    onChange={(columnGrandTotals) => set({ columnGrandTotals })}
                />
                <select
                    aria-label="Column grand totals at"
                    value={totals.columnGrandTotalsAt}
                    disabled={!totals.columnGrandTotals}
                    onChange={(event) =>
                        set({
                            columnGrandTotalsAt: event.target
                                .value as Totals['columnGrandTotalsAt'],
                        })
                    }
                >
                    <option value="top">At the top</option>
                    <option value="bottom">At the bottom</option>
                </select>
            </div>
            <div className="dm-an-row2">
                <Check
                    checked={totals.rowGrandTotals}
                    label="Row grand totals"
                    onChange={(rowGrandTotals) => set({ rowGrandTotals })}
                />
                <select
                    aria-label="Row grand totals at"
                    value={totals.rowGrandTotalsAt}
                    disabled={!totals.rowGrandTotals}
                    onChange={(event) =>
                        set({ rowGrandTotalsAt: event.target.value as Totals['rowGrandTotalsAt'] })
                    }
                >
                    <option value="left">On the left</option>
                    <option value="right">On the right</option>
                </select>
            </div>
            <Check
                checked={subtotals}
                label={
                    subtotalPills.length > 0
                        ? 'Subtotals for every outer header'
                        : 'Subtotals (needs two headers on a shelf)'
                }
                onChange={setSubtotals}
            />
            <Field label="Total using">
                <select
                    value={totals.using}
                    onChange={(event) => set({ using: event.target.value as Totals['using'] })}
                >
                    <option value="automatic">Automatic (the underlying rows)</option>
                    <option value="sum">Sum of the marks</option>
                    <option value="avg">Average of the marks</option>
                    <option value="min">Minimum of the marks</option>
                    <option value="max">Maximum of the marks</option>
                </select>
            </Field>
        </Modal>
    );
}
