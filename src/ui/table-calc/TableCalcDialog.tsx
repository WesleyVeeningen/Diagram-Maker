// "Edit table calculation": the calculation type and its settings, and "compute using":
// Table / Pane / Cell, or Specific Dimensions with "at the level" and "restarting every".
// Applying runs one store command, so it is one undo step.
//
// Same modal as the calc editor: centred, scales in, Escape or Cancel closes, focus stays
// inside and goes back to the pill afterwards.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type {
    Addressing,
    DataSource,
    DimRef,
    Pill,
    QuickTableCalc,
    Sheet,
    TableCalc,
} from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import {
    defaultCompute,
    isTableCalcField,
    layoutAddressings,
    quickCalcs,
    sheetDimensions,
    tableCalcCommand,
    type QuickType,
} from './options.ts';
import '../calc-editor/calc-editor.css';
import './table-calc.css';

export interface TableCalcDialogProps {
    sheet: Sheet;
    pill: Pill;
    title: string;
    dataSource: DataSource;
    onClose(): void;
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled)';

const refKey = (ref: DimRef) => JSON.stringify([ref.field, ref.date ?? null]);

export function TableCalcDialog({ sheet, pill, title, dataSource, onClose }: TableCalcDialogProps) {
    const store = useEditorStore();
    const parameters = useEditor((s) => s.workbook.parameters);
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const formula = isTableCalcField(
        dataSource.fields.find((field) => field.id === pill.field),
        dataSource,
        parameters,
    );

    const dimensions = useMemo(() => sheetDimensions(sheet, dataSource), [sheet, dataSource]);
    // A formula field is a table calc by itself, so "none" is a choice for it
    const [quick, setQuick] = useState<QuickTableCalc | undefined>(
        () => pill.tableCalc?.quick ?? (formula ? undefined : quickCalcs[0].quick),
    );
    const [compute, setCompute] = useState<Addressing>(
        () => pill.tableCalc?.compute ?? defaultCompute(sheet, dataSource),
    );

    // Focus the first control; give focus back to the pill on close
    useEffect(() => {
        const opener = document.activeElement as HTMLElement | null;
        dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
        return () => opener?.focus?.();
    }, []);

    function apply() {
        const tableCalc: TableCalc = { ...pill.tableCalc, compute };
        if (quick) tableCalc.quick = quick;
        else delete tableCalc.quick;
        store.getState().dispatch(tableCalcCommand(sheet.id, pill.id, title, tableCalc));
        onClose();
    }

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

    // Specific Dimensions: the checked dimensions, in view order
    const specific = compute.using === 'specific' ? compute : undefined;
    const checked = specific ? specific.fields.map(refKey) : [];
    const checkedDimensions = dimensions.filter((d) => checked.includes(refKey(d.ref)));

    function setSpecific(next: Partial<Extract<Addressing, { using: 'specific' }>>) {
        const base = specific ?? { using: 'specific' as const, fields: [] };
        const merged = { ...base, ...next };
        // Keep "at the level" and "restarting every" on dimensions that are still checked
        const still = (ref: DimRef | undefined) =>
            ref && merged.fields.some((field) => refKey(field) === refKey(ref));
        if (!still(merged.atLevel)) delete merged.atLevel;
        if (!still(merged.restartEvery)) delete merged.restartEvery;
        setCompute(merged);
    }

    function toggleDimension(ref: DimRef, on: boolean) {
        const keys = on ? [...checked, refKey(ref)] : checked.filter((key) => key !== refKey(ref));
        const fields = dimensions.filter((d) => keys.includes(refKey(d.ref))).map((d) => d.ref);
        setSpecific({ fields });
    }

    const refByKey = (key: string) => dimensions.find((d) => refKey(d.ref) === key)?.ref;

    return createPortal(
        <div
            className="dm-dialog-backdrop"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                ref={dialogRef}
                className="dm-dialog dm-tc"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid="table-calc-dialog"
                onKeyDown={onKeyDown}
            >
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        apply();
                    }}
                >
                    <header className="dm-dialog-head">
                        <h2 id={titleId} className="dm-dialog-title">
                            Table calculation <span className="dm-tc-of">{title}</span>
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

                    <div className="dm-tc-body">
                        <section className="dm-tc-section">
                            <label className="dm-tc-field">
                                <span className="dm-tc-label">Calculation type</span>
                                <select
                                    value={quick?.type ?? ''}
                                    data-testid="table-calc-type"
                                    onChange={(event) => {
                                        const type = event.target.value as QuickType | '';
                                        setQuick(
                                            quickCalcs.find((calc) => calc.type === type)?.quick,
                                        );
                                    }}
                                >
                                    {formula ? <option value="">The formula itself</option> : null}
                                    {quickCalcs.map((calc) => (
                                        <option key={calc.type} value={calc.type}>
                                            {calc.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {quick ? <QuickSettings quick={quick} onChange={setQuick} /> : null}
                        </section>

                        <fieldset className="dm-tc-section">
                            <legend className="dm-tc-label">Compute using</legend>
                            <div className="dm-tc-options" role="radiogroup">
                                {layoutAddressings.map((option) => (
                                    <label key={option.using} className="dm-tc-option">
                                        <input
                                            type="radio"
                                            name="compute"
                                            checked={compute.using === option.using}
                                            onChange={() => setCompute({ using: option.using })}
                                        />
                                        {option.label}
                                    </label>
                                ))}
                                <label className="dm-tc-option">
                                    <input
                                        type="radio"
                                        name="compute"
                                        checked={compute.using === 'specific'}
                                        disabled={dimensions.length === 0}
                                        onChange={() => setSpecific({})}
                                    />
                                    Specific dimensions
                                </label>
                            </div>

                            {specific ? (
                                <div className="dm-tc-specific">
                                    <ul className="dm-tc-dims" aria-label="Addressed dimensions">
                                        {dimensions.map((dimension) => (
                                            <li key={refKey(dimension.ref)}>
                                                <label className="dm-tc-option">
                                                    <input
                                                        type="checkbox"
                                                        checked={checked.includes(
                                                            refKey(dimension.ref),
                                                        )}
                                                        onChange={(event) =>
                                                            toggleDimension(
                                                                dimension.ref,
                                                                event.target.checked,
                                                            )
                                                        }
                                                    />
                                                    <span className="dm-tc-dim">
                                                        {dimension.label}
                                                    </span>
                                                </label>
                                            </li>
                                        ))}
                                    </ul>
                                    <label className="dm-tc-field">
                                        <span className="dm-tc-label">At the level</span>
                                        <select
                                            value={specific.atLevel ? refKey(specific.atLevel) : ''}
                                            disabled={checkedDimensions.length < 2}
                                            onChange={(event) => {
                                                const ref = refByKey(event.target.value);
                                                setSpecific(
                                                    ref ? { atLevel: ref } : { atLevel: undefined },
                                                );
                                            }}
                                        >
                                            <option value="">Deepest</option>
                                            {checkedDimensions.map((d) => (
                                                <option key={refKey(d.ref)} value={refKey(d.ref)}>
                                                    {d.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className="dm-tc-field">
                                        <span className="dm-tc-label">Restarting every</span>
                                        <select
                                            value={
                                                specific.restartEvery
                                                    ? refKey(specific.restartEvery)
                                                    : ''
                                            }
                                            disabled={checkedDimensions.length < 2}
                                            data-testid="table-calc-restart"
                                            onChange={(event) => {
                                                const ref = refByKey(event.target.value);
                                                setSpecific(
                                                    ref
                                                        ? { restartEvery: ref }
                                                        : { restartEvery: undefined },
                                                );
                                            }}
                                        >
                                            <option value="">None</option>
                                            {checkedDimensions.slice(0, -1).map((d) => (
                                                <option key={refKey(d.ref)} value={refKey(d.ref)}>
                                                    {d.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                </div>
                            ) : null}
                        </fieldset>

                        <p className="dm-tc-note">
                            Table calculations run on the marks in the view. Combinations without
                            data have no mark, so they are skipped.
                        </p>
                    </div>

                    <footer className="dm-dialog-foot">
                        <span className="dm-tc-spacer" />
                        <button type="button" className="dm-btn" onClick={onClose}>
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="dm-btn is-primary"
                            data-testid="table-calc-apply"
                        >
                            Apply
                        </button>
                    </footer>
                </form>
            </div>
        </div>,
        document.body,
    );
}

// The settings of each quick table calc
function QuickSettings({
    quick,
    onChange,
}: {
    quick: QuickTableCalc;
    onChange(quick: QuickTableCalc): void;
}) {
    const aggregations = (
        <Choice
            label="Aggregation"
            value={'aggregation' in quick ? quick.aggregation : 'sum'}
            options={[
                ['sum', 'Sum'],
                ['avg', 'Average'],
                ['min', 'Minimum'],
                ['max', 'Maximum'],
            ]}
            onChange={(aggregation) => onChange({ ...quick, aggregation } as QuickTableCalc)}
        />
    );
    const direction = 'direction' in quick && (
        <Choice
            label="Order"
            value={quick.direction}
            options={[
                ['desc', 'Descending'],
                ['asc', 'Ascending'],
            ]}
            onChange={(value) => onChange({ ...quick, direction: value } as QuickTableCalc)}
        />
    );

    switch (quick.type) {
        case 'runningTotal':
            return aggregations;
        case 'difference':
        case 'percentDifference':
            return (
                <Choice
                    label="Relative to"
                    value={quick.relativeTo}
                    options={[
                        ['previous', 'Previous'],
                        ['next', 'Next'],
                        ['first', 'First'],
                        ['last', 'Last'],
                    ]}
                    onChange={(relativeTo) => onChange({ ...quick, relativeTo })}
                />
            );
        case 'rank':
            return (
                <>
                    {direction}
                    <Choice
                        label="Ties"
                        value={quick.variant}
                        options={[
                            ['competition', 'Competition (1, 2, 2, 4)'],
                            ['modified', 'Modified competition (1, 3, 3, 4)'],
                            ['dense', 'Dense (1, 2, 2, 3)'],
                            ['unique', 'Unique (1, 2, 3, 4)'],
                        ]}
                        onChange={(variant) => onChange({ ...quick, variant })}
                    />
                </>
            );
        case 'percentile':
            return direction;
        case 'movingCalc':
            return (
                <>
                    {aggregations}
                    <div className="dm-tc-row">
                        <NumberField
                            label="Previous values"
                            value={quick.previous}
                            onChange={(previous) => onChange({ ...quick, previous })}
                        />
                        <NumberField
                            label="Next values"
                            value={quick.next}
                            onChange={(next) => onChange({ ...quick, next })}
                        />
                    </div>
                    <label className="dm-tc-option">
                        <input
                            type="checkbox"
                            checked={quick.includeCurrent}
                            onChange={(event) =>
                                onChange({ ...quick, includeCurrent: event.target.checked })
                            }
                        />
                        Include the current value
                    </label>
                </>
            );
        default:
            return null;
    }
}

function Choice<T extends string>({
    label,
    value,
    options,
    onChange,
}: {
    label: string;
    value: T;
    options: [T, string][];
    onChange(value: T): void;
}) {
    return (
        <label className="dm-tc-field">
            <span className="dm-tc-label">{label}</span>
            <select value={value} onChange={(event) => onChange(event.target.value as T)}>
                {options.map(([option, text]) => (
                    <option key={option} value={option}>
                        {text}
                    </option>
                ))}
            </select>
        </label>
    );
}

function NumberField({
    label,
    value,
    onChange,
}: {
    label: string;
    value: number;
    onChange(value: number): void;
}) {
    return (
        <label className="dm-tc-field">
            <span className="dm-tc-label">{label}</span>
            <input
                type="number"
                min={0}
                step={1}
                value={value}
                onChange={(event) => {
                    const next = Math.max(0, Math.floor(Number(event.target.value)));
                    if (Number.isFinite(next)) onChange(next);
                }}
            />
        </label>
    );
}
