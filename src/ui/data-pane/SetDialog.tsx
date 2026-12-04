// Create or edit a set: hand-picked members, a condition on an aggregate, or the top / bottom
// N by an aggregate (N typed or from a parameter). Combining two sets on the same field is
// its own mode, opened from a set's menu.
import { useState } from 'react';
import { freeFieldName, isParameterRef, newSetField } from '../../calc/params/index.ts';
import type {
    Aggregation,
    Comparison,
    DataSource,
    Field,
    Parameter,
    ParameterRef,
    Scalar,
    SetDefinition,
    SetField,
} from '../../spec/index.ts';
import { aggregationLabels } from '../labels.ts';
import { addFieldCommand, replaceFieldCommand } from './commands.ts';
import { Dialog, FormRow } from './Dialog.tsx';
import { MemberChecklist } from './GroupDialog.tsx';
import { useMembers } from './members.ts';
import { useRunCommand } from './run.ts';

type Mode = 'fixed' | 'condition' | 'topN' | 'combined';

const modeLabels: Record<Exclude<Mode, 'combined'>, string> = {
    fixed: 'Members',
    condition: 'Condition',
    topN: 'Top',
};

const combineLabels: Record<Extract<SetDefinition, { kind: 'combined' }>['op'], string> = {
    union: 'All members in both sets',
    intersect: 'Shared members only',
    leftExcept: 'Left minus shared',
    rightExcept: 'Right minus shared',
};

const aggregations: Aggregation[] = ['sum', 'avg', 'min', 'max', 'count', 'countd', 'median'];
const comparisons: Comparison[] = ['>', '>=', '<', '<=', '=', '<>'];

interface SetDialogProps {
    dataSource: DataSource;
    of: Field;
    set?: SetField;
    // Open in combined mode with this set on the left
    combineWith?: SetField;
    parameters: Parameter[];
    onClose(): void;
}

// A number field that can switch to a parameter
function NumberOrParameter({
    id,
    value,
    parameters,
    onChange,
    label,
}: {
    id: string;
    value: number | ParameterRef | undefined;
    parameters: Parameter[];
    onChange(value: number | ParameterRef | undefined): void;
    label: string;
}) {
    const numeric = parameters.filter((p) => p.dataType === 'integer' || p.dataType === 'float');
    const [text, setText] = useState(
        typeof value === 'number' ? String(value) : value === undefined ? '' : '',
    );
    const current = isParameterRef(value) ? `param:${value.parameter}` : 'value';
    return (
        <div className="dm-inline-form">
            {current === 'value' ? (
                <input
                    id={id}
                    aria-label={label}
                    className="dm-input is-number"
                    inputMode="decimal"
                    value={text}
                    onChange={(event) => {
                        setText(event.target.value);
                        const n = Number(event.target.value);
                        onChange(
                            event.target.value.trim() !== '' && Number.isFinite(n) ? n : undefined,
                        );
                    }}
                    autoComplete="off"
                />
            ) : null}
            {numeric.length > 0 ? (
                <div className="dm-select">
                    <select
                        aria-label={`${label} from`}
                        value={current}
                        onChange={(event) => {
                            const picked = event.target.value;
                            if (picked === 'value') {
                                const n = Number(text);
                                onChange(text.trim() !== '' && Number.isFinite(n) ? n : undefined);
                            } else onChange({ parameter: picked.slice('param:'.length) });
                        }}
                    >
                        <option value="value">Fixed</option>
                        {numeric.map((parameter) => (
                            <option key={parameter.id} value={`param:${parameter.id}`}>
                                {parameter.name}
                            </option>
                        ))}
                    </select>
                </div>
            ) : null}
        </div>
    );
}

export function SetDialog({
    dataSource,
    of,
    set,
    combineWith,
    parameters,
    onClose,
}: SetDialogProps) {
    const run = useRunCommand();
    const definition = set?.definition;
    const initialMode: Mode = combineWith ? 'combined' : (definition?.kind ?? 'fixed');
    const [mode, setMode] = useState<Mode>(initialMode);
    const [name, setName] = useState(
        set?.name ??
            freeFieldName(
                dataSource,
                combineWith ? `${combineWith.name} combined` : `${of.name} set`,
            ),
    );
    const [error, setError] = useState<string>();

    // Members
    const members = useMembers(dataSource, of.id, parameters);
    const [picked, setPicked] = useState<Scalar[]>(
        definition?.kind === 'fixed' ? definition.members : [],
    );

    // Condition and Top N share the aggregate they rank or test
    const measures = dataSource.fields.filter((f) => f.role === 'measure' && !f.hidden);
    const rankedBy = definition?.kind === 'topN' ? definition : undefined;
    const tested =
        definition?.kind === 'condition' && definition.condition.kind === 'compare'
            ? definition.condition
            : undefined;
    const [by, setBy] = useState(rankedBy?.by ?? tested?.by ?? measures[0]?.id ?? '');
    const [aggregation, setAggregation] = useState<Aggregation>(
        rankedBy?.aggregation ?? tested?.aggregation ?? 'sum',
    );
    const [op, setOp] = useState<Comparison>(tested?.op ?? '>');
    const [threshold, setThreshold] = useState<number | ParameterRef | undefined>(tested?.value);
    const [direction, setDirection] = useState<'top' | 'bottom'>(rankedBy?.direction ?? 'top');
    const [n, setN] = useState<number | ParameterRef | undefined>(rankedBy?.n ?? 10);

    // Combined
    const left = combineWith ?? (definition?.kind === 'combined' ? undefined : set);
    const otherSets = dataSource.fields.filter(
        (f): f is SetField => f.source === 'set' && f.of === of.id && f.id !== set?.id,
    );
    const [leftId, setLeftId] = useState(
        definition?.kind === 'combined' ? definition.left : (left?.id ?? ''),
    );
    const [rightId, setRightId] = useState(
        definition?.kind === 'combined'
            ? definition.right
            : (otherSets.find((f) => f.id !== leftId)?.id ?? ''),
    );
    const [combineOp, setCombineOp] = useState<Extract<SetDefinition, { kind: 'combined' }>['op']>(
        definition?.kind === 'combined' ? definition.op : 'union',
    );

    function build(): SetDefinition | string {
        switch (mode) {
            case 'fixed':
                return { kind: 'fixed', members: picked };
            case 'condition':
                if (!by) return 'Pick a field for the condition';
                if (threshold === undefined) return 'Type the value to compare with';
                return {
                    kind: 'condition',
                    condition: { kind: 'compare', by, aggregation, op, value: threshold },
                };
            case 'topN':
                if (!by) return 'Pick a field to rank by';
                if (
                    n === undefined ||
                    (typeof n === 'number' && !(n >= 1 && Number.isInteger(n)))
                ) {
                    return 'N must be a whole number of 1 or more';
                }
                return { kind: 'topN', direction, n, by, aggregation };
            case 'combined':
                if (!leftId || !rightId) return 'Pick two sets';
                if (leftId === rightId) return 'Pick two different sets';
                return { kind: 'combined', left: leftId, right: rightId, op: combineOp };
        }
    }

    const built = build();
    const problem = !name.trim()
        ? 'Give the set a name'
        : typeof built === 'string'
          ? built
          : undefined;

    function submit() {
        if (typeof built === 'string') return;
        const field = newSetField(of, built, name);
        const command = set
            ? replaceFieldCommand(dataSource.id, { ...field, id: set.id } as SetField)
            : addFieldCommand(dataSource.id, field);
        const failed = run(command);
        if (failed) setError(failed);
        else onClose();
    }

    const setsOnField = dataSource.fields.filter(
        (f): f is SetField => f.source === 'set' && f.of === of.id && f.id !== set?.id,
    );

    return (
        <Dialog
            title={set ? `Edit ${set.name}` : `Create a set of ${of.name}`}
            submitLabel={set ? 'Save' : 'Create'}
            problem={problem ?? error}
            onSubmit={submit}
            onClose={onClose}
            wide
            testId="set-dialog"
        >
            <FormRow label="Name" htmlFor="set-name">
                <input
                    id="set-name"
                    className="dm-input"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="off"
                />
            </FormRow>
            {mode !== 'combined' ? (
                <div className="dm-segmented" role="tablist" aria-label="Set by">
                    {(Object.keys(modeLabels) as (keyof typeof modeLabels)[]).map((key) => (
                        <button
                            key={key}
                            type="button"
                            role="tab"
                            aria-selected={mode === key}
                            onClick={() => setMode(key)}
                        >
                            {modeLabels[key]}
                        </button>
                    ))}
                </div>
            ) : null}

            {mode === 'fixed' ? (
                <MemberChecklist
                    status={members.status}
                    values={members.status === 'ready' ? members.value.values : []}
                    isChecked={(value) => picked.includes(value)}
                    onToggle={(value) =>
                        setPicked(
                            picked.includes(value)
                                ? picked.filter((m) => m !== value)
                                : [...picked, value],
                        )
                    }
                />
            ) : null}

            {mode === 'condition' || mode === 'topN' ? (
                <>
                    {mode === 'topN' ? (
                        <FormRow label="Keep" htmlFor="set-n">
                            <div className="dm-inline-form">
                                <div className="dm-select">
                                    <select
                                        aria-label="Top or bottom"
                                        value={direction}
                                        onChange={(event) =>
                                            setDirection(event.target.value as 'top' | 'bottom')
                                        }
                                    >
                                        <option value="top">Top</option>
                                        <option value="bottom">Bottom</option>
                                    </select>
                                </div>
                                <NumberOrParameter
                                    id="set-n"
                                    label="N"
                                    value={n}
                                    parameters={parameters}
                                    onChange={setN}
                                />
                            </div>
                        </FormRow>
                    ) : null}
                    <FormRow label="By" htmlFor="set-by">
                        <div className="dm-inline-form">
                            <div className="dm-select">
                                <select
                                    aria-label="Aggregation"
                                    value={aggregation}
                                    onChange={(event) =>
                                        setAggregation(event.target.value as Aggregation)
                                    }
                                >
                                    {aggregations.map((a) => (
                                        <option key={a} value={a}>
                                            {aggregationLabels[a].name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="dm-select">
                                <select
                                    id="set-by"
                                    aria-label="Field"
                                    value={by}
                                    onChange={(event) => setBy(event.target.value)}
                                >
                                    {measures.map((f) => (
                                        <option key={f.id} value={f.id}>
                                            {f.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>
                    </FormRow>
                    {mode === 'condition' ? (
                        <FormRow label="Is" htmlFor="set-value">
                            <div className="dm-inline-form">
                                <div className="dm-select">
                                    <select
                                        aria-label="Comparison"
                                        value={op}
                                        onChange={(event) =>
                                            setOp(event.target.value as Comparison)
                                        }
                                    >
                                        {comparisons.map((c) => (
                                            <option key={c} value={c}>
                                                {c}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <NumberOrParameter
                                    id="set-value"
                                    label="Value"
                                    value={threshold}
                                    parameters={parameters}
                                    onChange={setThreshold}
                                />
                            </div>
                        </FormRow>
                    ) : null}
                </>
            ) : null}

            {mode === 'combined' ? (
                <>
                    <FormRow label="Left set" htmlFor="set-left">
                        <div className="dm-select">
                            <select
                                id="set-left"
                                value={leftId}
                                onChange={(event) => setLeftId(event.target.value)}
                            >
                                {setsOnField.map((f) => (
                                    <option key={f.id} value={f.id}>
                                        {f.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </FormRow>
                    <FormRow label="Right set" htmlFor="set-right">
                        <div className="dm-select">
                            <select
                                id="set-right"
                                value={rightId}
                                onChange={(event) => setRightId(event.target.value)}
                            >
                                <option value="">Pick a set</option>
                                {setsOnField.map((f) => (
                                    <option key={f.id} value={f.id}>
                                        {f.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </FormRow>
                    <FormRow label="Keep">
                        <div className="dm-radio-list" role="radiogroup" aria-label="Combine">
                            {(Object.keys(combineLabels) as (keyof typeof combineLabels)[]).map(
                                (key) => (
                                    <label key={key} className="dm-check">
                                        <input
                                            type="radio"
                                            name="combine"
                                            checked={combineOp === key}
                                            onChange={() => setCombineOp(key)}
                                        />
                                        {combineLabels[key]}
                                    </label>
                                ),
                            )}
                        </div>
                    </FormRow>
                </>
            ) : null}
        </Dialog>
    );
}
