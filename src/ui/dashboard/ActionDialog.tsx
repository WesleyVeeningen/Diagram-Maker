// Add or edit one dashboard action (#28): its sources, trigger, targets, field mapping and
// what clearing the selection does. The rules live in src/dashboard/actions; this only
// edits an Action value and hands it to saveAction.
import '../data-pane/data-pane.css';
import { useId, useState, type ReactNode } from 'react';
import { parseParameterInput } from '../../calc/params/index.ts';
import {
    ACTION_KINDS,
    actionProblem,
    dashboardSheets,
    saveAction,
} from '../../dashboard/actions/index.ts';
import type {
    Action,
    Aggregation,
    Dashboard,
    DatePart,
    Field,
    Id,
    Workbook,
} from '../../spec/index.ts';
import { Dialog, FormRow } from '../data-pane/Dialog.tsx';
import { useEditorStore } from '../context.ts';
import { aggregationLabels } from '../labels.ts';
import { Icon } from '../shell/Icon.tsx';
import { dashboardCommand, tabName } from './commands.ts';

type Of<K extends Action['kind']> = Extract<Action, { kind: K }>;

const runOnLabels: Record<Action['runOn'], string> = {
    hover: 'Hover',
    select: 'Select',
    menu: 'Menu',
};

const datePartLabels: Record<DatePart, string> = {
    year: 'Year',
    quarter: 'Quarter',
    month: 'Month',
    week: 'Week',
    weekday: 'Weekday',
    day: 'Day',
    hour: 'Hour',
    minute: 'Minute',
    second: 'Second',
};

const aggregations: Aggregation[] = ['sum', 'avg', 'min', 'max', 'median', 'count', 'countd'];

function fieldsOfSheet(workbook: Workbook, sheetId: Id | undefined): Field[] {
    const sheet = workbook.sheets.find((s) => s.id === sheetId);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    return (dataSource?.fields ?? []).filter((f) => !f.hidden);
}

const dimensionsOf = (workbook: Workbook, sheetId: Id | undefined) =>
    fieldsOfSheet(workbook, sheetId).filter((f) => f.role === 'dimension');

// Radio buttons as one segmented control
function Segmented<T extends string>({
    label,
    value,
    options,
    onChange,
}: {
    label: string;
    value: T;
    options: { value: T; label: string }[];
    onChange(value: T): void;
}) {
    return (
        <div className="dm-segmented dm-action-segmented" role="radiogroup" aria-label={label}>
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={value === option.value}
                    onClick={() => onChange(option.value)}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}

function Select({
    label,
    id,
    value,
    onChange,
    children,
}: {
    label: string;
    id?: string;
    value: string;
    onChange(value: string): void;
    children: ReactNode;
}) {
    return (
        <div className="dm-select">
            <select
                id={id}
                aria-label={label}
                value={value}
                onChange={(event) => onChange(event.target.value)}
            >
                {children}
            </select>
        </div>
    );
}

// Sheets as checkboxes
function SheetChecklist({
    label,
    workbook,
    sheets,
    picked,
    onChange,
}: {
    label: string;
    workbook: Workbook;
    sheets: Id[];
    picked: Id[];
    onChange(picked: Id[]): void;
}) {
    return (
        <div className="dm-checklist" role="group" aria-label={label}>
            {sheets.map((id) => (
                <label key={id} className="dm-check">
                    <input
                        type="checkbox"
                        checked={picked.includes(id)}
                        onChange={(event) =>
                            onChange(
                                event.target.checked
                                    ? sheets.filter((s) => s === id || picked.includes(s))
                                    : picked.filter((s) => s !== id),
                            )
                        }
                    />
                    {tabName(workbook, id)}
                </label>
            ))}
        </div>
    );
}

// Selected fields of a filter action: source field → target field, one row per pair
function FieldPairs({
    workbook,
    action,
    onChange,
}: {
    workbook: Workbook;
    action: Of<'filter'>;
    onChange(action: Of<'filter'>): void;
}) {
    const sources = dimensionsOf(workbook, action.sources[0]);
    const targets = dimensionsOf(workbook, action.targets[0]);
    const pairs = action.fields.mode === 'selected' ? action.fields.pairs : [];
    const setPairs = (next: { source: Id; target: Id }[]) =>
        onChange({ ...action, fields: { mode: 'selected', pairs: next } });
    return (
        <div className="dm-action-pairs" data-testid="action-pairs">
            {pairs.map((pair, i) => (
                <div key={i} className="dm-action-pair">
                    <Select
                        label={`Source field ${i + 1}`}
                        value={pair.source}
                        onChange={(source) =>
                            setPairs(
                                pairs.map((p, j) =>
                                    j === i
                                        ? {
                                              source,
                                              // Same field on the target, when it has it
                                              target: targets.some((t) => t.id === source)
                                                  ? source
                                                  : p.target,
                                          }
                                        : p,
                                ),
                            )
                        }
                    >
                        {sources.map((f) => (
                            <option key={f.id} value={f.id}>
                                {f.name}
                            </option>
                        ))}
                    </Select>
                    <Icon name="chev" size={12} />
                    <Select
                        label={`Target field ${i + 1}`}
                        value={pair.target}
                        onChange={(target) =>
                            setPairs(pairs.map((p, j) => (j === i ? { ...p, target } : p)))
                        }
                    >
                        {targets.map((f) => (
                            <option key={f.id} value={f.id}>
                                {f.name}
                            </option>
                        ))}
                    </Select>
                    <button
                        type="button"
                        className="dm-btn is-icon"
                        aria-label={`Remove pair ${i + 1}`}
                        onClick={() => setPairs(pairs.filter((_, j) => j !== i))}
                    >
                        <Icon name="close" size={12} />
                    </button>
                </div>
            ))}
            <button
                type="button"
                className="dm-btn"
                disabled={sources.length === 0 || targets.length === 0}
                onClick={() => {
                    const source = sources.find((f) => !pairs.some((p) => p.source === f.id));
                    if (!source) return;
                    const target = targets.find((t) => t.id === source.id) ?? targets[0];
                    setPairs([...pairs, { source: source.id, target: target.id }]);
                }}
            >
                <Icon name="plus" size={12} />
                Add field
            </button>
        </div>
    );
}

function FilterFields({
    workbook,
    action,
    onChange,
}: {
    workbook: Workbook;
    action: Of<'filter'>;
    onChange(action: Of<'filter'>): void;
}) {
    return (
        <>
            <FormRow label="Target sheets">
                <SheetChecklist
                    label="Target sheets"
                    workbook={workbook}
                    sheets={workbook.sheets.map((s) => s.id)}
                    picked={action.targets}
                    onChange={(targets) => onChange({ ...action, targets })}
                />
            </FormRow>
            <FormRow label="Clearing">
                <Segmented
                    label="Clearing the selection"
                    value={action.onClear}
                    options={[
                        { value: 'keep', label: 'Keep filter' },
                        { value: 'showAll', label: 'Show all' },
                        { value: 'excludeAll', label: 'Exclude all' },
                    ]}
                    onChange={(onClear) => onChange({ ...action, onClear })}
                />
            </FormRow>
            <FormRow
                label="Filter on"
                hint={
                    action.fields.mode === 'all'
                        ? 'Every dimension of the selected marks.'
                        : 'Only these fields. Map them when the sheets use other data.'
                }
            >
                <Segmented
                    label="Target filters"
                    value={action.fields.mode}
                    options={[
                        { value: 'all', label: 'All fields' },
                        { value: 'selected', label: 'Selected fields' },
                    ]}
                    onChange={(mode) => {
                        if (mode === 'all') onChange({ ...action, fields: { mode } });
                        else {
                            const first = dimensionsOf(workbook, action.sources[0])[0];
                            onChange({
                                ...action,
                                fields: {
                                    mode,
                                    pairs: first ? [{ source: first.id, target: first.id }] : [],
                                },
                            });
                        }
                    }}
                />
                {action.fields.mode === 'selected' ? (
                    <FieldPairs workbook={workbook} action={action} onChange={onChange} />
                ) : null}
            </FormRow>
            <FormRow label="">
                <label className="dm-check">
                    <input
                        type="checkbox"
                        checked={action.singleSelectOnly}
                        onChange={(event) =>
                            onChange({ ...action, singleSelectOnly: event.target.checked })
                        }
                    />
                    Run on single select only
                </label>
            </FormRow>
        </>
    );
}

function HighlightFields({
    workbook,
    action,
    onChange,
}: {
    workbook: Workbook;
    action: Of<'highlight'>;
    onChange(action: Of<'highlight'>): void;
}) {
    const dims = dimensionsOf(workbook, action.sources[0]);
    const mode = action.fields;
    return (
        <>
            <FormRow label="Target sheets">
                <SheetChecklist
                    label="Target sheets"
                    workbook={workbook}
                    sheets={workbook.sheets.map((s) => s.id)}
                    picked={action.targets}
                    onChange={(targets) => onChange({ ...action, targets })}
                />
            </FormRow>
            <FormRow label="Match on">
                <Segmented
                    label="Target highlighting"
                    value={mode.mode}
                    options={[
                        { value: 'all', label: 'All fields' },
                        { value: 'selected', label: 'Selected fields' },
                        { value: 'dates', label: 'Dates and times' },
                    ]}
                    onChange={(next) =>
                        onChange({
                            ...action,
                            fields:
                                next === 'all'
                                    ? { mode: 'all' }
                                    : next === 'selected'
                                      ? { mode: 'selected', fields: dims[0] ? [dims[0].id] : [] }
                                      : { mode: 'dates', part: 'month' },
                        })
                    }
                />
                {mode.mode === 'selected' ? (
                    <div className="dm-checklist" role="group" aria-label="Fields">
                        {dims.map((f) => (
                            <label key={f.id} className="dm-check">
                                <input
                                    type="checkbox"
                                    checked={mode.fields.includes(f.id)}
                                    onChange={(event) =>
                                        onChange({
                                            ...action,
                                            fields: {
                                                mode: 'selected',
                                                fields: event.target.checked
                                                    ? [...mode.fields, f.id]
                                                    : mode.fields.filter((id) => id !== f.id),
                                            },
                                        })
                                    }
                                />
                                {f.name}
                            </label>
                        ))}
                    </div>
                ) : null}
                {mode.mode === 'dates' ? (
                    <Select
                        label="Date part"
                        value={mode.part}
                        onChange={(part) =>
                            onChange({
                                ...action,
                                fields: { mode: 'dates', part: part as DatePart },
                            })
                        }
                    >
                        {Object.entries(datePartLabels).map(([part, label]) => (
                            <option key={part} value={part}>
                                {label}
                            </option>
                        ))}
                    </Select>
                ) : null}
            </FormRow>
        </>
    );
}

function ParameterFields({
    workbook,
    action,
    onChange,
}: {
    workbook: Workbook;
    action: Of<'parameter'>;
    onChange(action: Of<'parameter'>): void;
}) {
    const fields = fieldsOfSheet(workbook, action.sources[0]);
    const parameter = workbook.parameters.find((p) => p.id === action.parameterId);
    const [clearText, setClearText] = useState(
        action.onClear.mode === 'set' ? String(action.onClear.value ?? '') : '',
    );
    const [clearError, setClearError] = useState<string>();
    return (
        <>
            <FormRow label="Parameter">
                <Select
                    label="Parameter"
                    value={action.parameterId}
                    onChange={(parameterId) => onChange({ ...action, parameterId })}
                >
                    {workbook.parameters.length === 0 ? (
                        <option value="">No parameters yet</option>
                    ) : null}
                    {workbook.parameters.map((p) => (
                        <option key={p.id} value={p.id}>
                            {p.name}
                        </option>
                    ))}
                </Select>
            </FormRow>
            <FormRow label="Field">
                <div className="dm-inline-form">
                    <Select
                        label="Source field"
                        value={action.field}
                        onChange={(field) => onChange({ ...action, field })}
                    >
                        {fields.map((f) => (
                            <option key={f.id} value={f.id}>
                                {f.name}
                            </option>
                        ))}
                    </Select>
                    <Select
                        label="Aggregation"
                        value={action.aggregation ?? ''}
                        onChange={(value) => {
                            const { aggregation: _drop, ...rest } = action;
                            void _drop;
                            onChange(value ? { ...rest, aggregation: value as Aggregation } : rest);
                        }}
                    >
                        <option value="">None</option>
                        {aggregations.map((a) => (
                            <option key={a} value={a}>
                                {aggregationLabels[a].name}
                            </option>
                        ))}
                    </Select>
                </div>
            </FormRow>
            <FormRow label="Clearing" hint={clearError}>
                <Segmented
                    label="Clearing the selection"
                    value={action.onClear.mode}
                    options={[
                        { value: 'keep', label: 'Keep value' },
                        { value: 'set', label: 'Set to' },
                    ]}
                    onChange={(mode) =>
                        onChange({
                            ...action,
                            onClear:
                                mode === 'keep'
                                    ? { mode }
                                    : { mode, value: parameter?.value ?? null },
                        })
                    }
                />
                {action.onClear.mode === 'set' ? (
                    <input
                        className="dm-input"
                        aria-label="Value when cleared"
                        value={clearText}
                        aria-invalid={clearError ? true : undefined}
                        onChange={(event) => {
                            setClearText(event.target.value);
                            if (!parameter) return;
                            const parsed = parseParameterInput(parameter, event.target.value);
                            setClearError(parsed.ok ? undefined : parsed.error);
                            if (parsed.ok)
                                onChange({
                                    ...action,
                                    onClear: { mode: 'set', value: parsed.value },
                                });
                        }}
                    />
                ) : null}
            </FormRow>
        </>
    );
}

function SetFields({
    workbook,
    action,
    onChange,
}: {
    workbook: Workbook;
    action: Of<'set'>;
    onChange(action: Of<'set'>): void;
}) {
    const sets = fieldsOfSheet(workbook, action.sources[0]).filter((f) => f.source === 'set');
    return (
        <>
            <FormRow label="Set" hint="Assign: the selected marks become the set's members.">
                <Select
                    label="Set"
                    value={action.setField}
                    onChange={(setField) => onChange({ ...action, setField })}
                >
                    {sets.length === 0 ? <option value="">No sets yet</option> : null}
                    {sets.map((f) => (
                        <option key={f.id} value={f.id}>
                            {f.name}
                        </option>
                    ))}
                </Select>
            </FormRow>
            <FormRow label="Clearing">
                <Segmented
                    label="Clearing the selection"
                    value={action.onClear}
                    options={[
                        { value: 'keep', label: 'Keep values' },
                        { value: 'addAll', label: 'Add all' },
                        { value: 'removeAll', label: 'Remove all' },
                    ]}
                    onChange={(onClear) => onChange({ ...action, onClear })}
                />
            </FormRow>
        </>
    );
}

function UrlFields({ action, onChange }: { action: Of<'url'>; onChange(action: Of<'url'>): void }) {
    const id = useId();
    return (
        <>
            <FormRow
                label="URL"
                htmlFor={id}
                hint="Put a field in angle brackets, like <Region>, or <Parameters.Name>."
            >
                <input
                    id={id}
                    className="dm-input"
                    value={action.template}
                    onChange={(event) => onChange({ ...action, template: event.target.value })}
                    autoComplete="off"
                    spellCheck={false}
                />
            </FormRow>
            <FormRow label="Open in">
                <Segmented
                    label="Open in"
                    value={action.target.mode === 'sameTab' ? 'sameTab' : 'newTab'}
                    options={[
                        { value: 'newTab', label: 'New tab' },
                        { value: 'sameTab', label: 'Same tab' },
                    ]}
                    onChange={(mode) => onChange({ ...action, target: { mode } })}
                />
            </FormRow>
            <FormRow label="">
                <label className="dm-check">
                    <input
                        type="checkbox"
                        checked={action.encodeValues}
                        onChange={(event) =>
                            onChange({ ...action, encodeValues: event.target.checked })
                        }
                    />
                    Encode values for the URL
                </label>
                <label className="dm-check">
                    <input
                        type="checkbox"
                        checked={!!action.multipleValues}
                        onChange={(event) => {
                            const { multipleValues: _drop, ...rest } = action;
                            void _drop;
                            onChange(
                                event.target.checked
                                    ? { ...rest, multipleValues: { delimiter: ',', escape: '\\' } }
                                    : rest,
                            );
                        }}
                    />
                    Allow several values, joined with a comma
                </label>
            </FormRow>
        </>
    );
}

interface ActionDialogProps {
    workbook: Workbook;
    dashboard: Dashboard;
    initial: Action;
    isNew: boolean;
    onClose(): void;
}

export function ActionDialog({ workbook, dashboard, initial, isNew, onClose }: ActionDialogProps) {
    const store = useEditorStore();
    const [action, setAction] = useState<Action>(initial);
    const nameId = useId();
    const kindLabel = ACTION_KINDS.find((k) => k.kind === action.kind)!.label;
    // Sheets on the dashboard first, then any the action already uses
    const sheets = [...new Set([...dashboardSheets(dashboard), ...action.sources])].filter((id) =>
        workbook.sheets.some((s) => s.id === id),
    );
    const problem = actionProblem(workbook, action);

    function save() {
        const label = `${isNew ? 'Add' : 'Change'} action ${action.name}`;
        store.getState().dispatch({
            ...dashboardCommand(dashboard.id, label, (d) => d),
            apply: (wb) => saveAction(wb, dashboard.id, action),
        });
        onClose();
    }

    return (
        <Dialog
            title={`${isNew ? 'Add' : 'Edit'} ${kindLabel.toLowerCase()} action`}
            submitLabel={isNew ? 'Add' : 'Save'}
            problem={problem}
            onSubmit={save}
            onClose={onClose}
            wide
            testId="action-dialog"
        >
            <FormRow label="Name" htmlFor={nameId}>
                <input
                    id={nameId}
                    className="dm-input"
                    value={action.name}
                    onChange={(event) => setAction({ ...action, name: event.target.value })}
                    autoComplete="off"
                />
            </FormRow>
            <FormRow label="Source sheets">
                <SheetChecklist
                    label="Source sheets"
                    workbook={workbook}
                    sheets={sheets}
                    picked={action.sources}
                    onChange={(sources) => setAction({ ...action, sources })}
                />
            </FormRow>
            <FormRow label="Run on">
                <Segmented
                    label="Run on"
                    value={action.runOn}
                    options={(['hover', 'select', 'menu'] as const).map((value) => ({
                        value,
                        label: runOnLabels[value],
                    }))}
                    onChange={(runOn) => setAction({ ...action, runOn })}
                />
            </FormRow>
            {action.kind === 'filter' ? (
                <FilterFields workbook={workbook} action={action} onChange={setAction} />
            ) : null}
            {action.kind === 'highlight' ? (
                <HighlightFields workbook={workbook} action={action} onChange={setAction} />
            ) : null}
            {action.kind === 'parameter' ? (
                <ParameterFields workbook={workbook} action={action} onChange={setAction} />
            ) : null}
            {action.kind === 'set' ? (
                <SetFields workbook={workbook} action={action} onChange={setAction} />
            ) : null}
            {action.kind === 'goToSheet' ? (
                <FormRow label="Go to">
                    <Select
                        label="Go to"
                        value={action.target}
                        onChange={(target) => setAction({ ...action, target })}
                    >
                        {workbook.order
                            .filter((id) => id !== dashboard.id)
                            .map((id) => (
                                <option key={id} value={id}>
                                    {tabName(workbook, id)}
                                </option>
                            ))}
                    </Select>
                </FormRow>
            ) : null}
            {action.kind === 'url' ? <UrlFields action={action} onChange={setAction} /> : null}
        </Dialog>
    );
}
