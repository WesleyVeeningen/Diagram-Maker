// Create or edit a parameter: name, data type, allowed values (all, a list, a range) and the
// current value. List lines read "value" or "value = Display name".
import { useState } from 'react';
import { allowedValue, parameterNameError, parseParameterInput } from '../../calc/params/index.ts';
import { nextId, type Parameter, type Scalar } from '../../spec/index.ts';
import { addParameterCommand, replaceParameterCommand } from './commands.ts';
import { Dialog, FormRow } from './Dialog.tsx';
import { useRunCommand } from './run.ts';

type DataType = Parameter['dataType'];
type AllowedKind = Parameter['allowed']['kind'];

const dataTypes: { value: DataType; label: string }[] = [
    { value: 'integer', label: 'Whole number' },
    { value: 'float', label: 'Decimal number' },
    { value: 'string', label: 'Text' },
    { value: 'boolean', label: 'True / false' },
    { value: 'date', label: 'Date' },
    { value: 'datetime', label: 'Date and time' },
];

const kindLabels: Record<AllowedKind, string> = { all: 'All', list: 'List', range: 'Range' };

function text(value: Scalar | undefined): string {
    return value === null || value === undefined ? '' : String(value);
}

function listText(parameter?: Parameter): string {
    if (parameter?.allowed.kind !== 'list') return '';
    return parameter.allowed.values
        .map((entry) => (entry.alias ? `${text(entry.value)} = ${entry.alias}` : text(entry.value)))
        .join('\n');
}

interface ParameterDialogProps {
    parameters: Parameter[];
    parameter?: Parameter;
    onClose(): void;
}

export function ParameterDialog({ parameters, parameter, onClose }: ParameterDialogProps) {
    const run = useRunCommand();
    const range = parameter?.allowed.kind === 'range' ? parameter.allowed : undefined;
    const [name, setName] = useState(parameter?.name ?? freeName(parameters));
    const [dataType, setDataType] = useState<DataType>(parameter?.dataType ?? 'integer');
    const [kind, setKind] = useState<AllowedKind>(parameter?.allowed.kind ?? 'range');
    const [valueText, setValueText] = useState(text(parameter?.value ?? 10));
    const [minText, setMinText] = useState(text(range ? range.min : 1));
    const [maxText, setMaxText] = useState(text(range ? range.max : 20));
    const [stepText, setStepText] = useState(text(range ? range.step : 1));
    const [listLines, setListLines] = useState(listText(parameter));
    const [error, setError] = useState<string>();

    const numeric = dataType === 'integer' || dataType === 'float';
    const rangeAllowed = numeric || dataType === 'date' || dataType === 'datetime';
    const shownKind = kind === 'range' && !rangeAllowed ? 'all' : kind;

    // Everything typed, as a parameter, or the first thing wrong with it
    function build(): Parameter | string {
        const nameProblem = parameterNameError(parameters, name, parameter?.id);
        if (nameProblem) return nameProblem;
        const draft: Parameter = {
            id:
                parameter?.id ??
                nextId(
                    'param',
                    parameters.map((p) => p.id),
                ),
            name: name.trim(),
            dataType,
            value: null,
            allowed: { kind: 'all' },
        };
        // Text as the parameter's type. Text parameters keep what was typed, trimmed.
        const parse = (input: string, what: string): { value: Scalar } | { error: string } => {
            const parsed = parseParameterInput(draft, dataType === 'string' ? input.trim() : input);
            return parsed.ok ? { value: parsed.value } : { error: `${what}: ${parsed.error}` };
        };

        if (shownKind === 'list') {
            const values: { value: Scalar; alias?: string }[] = [];
            for (const line of listLines.split('\n')) {
                if (!line.trim()) continue;
                const [raw, ...rest] = line.split('=');
                const parsed = parse(raw, `“${raw.trim()}”`);
                if ('error' in parsed) return parsed.error;
                const alias = rest.join('=').trim();
                values.push(alias ? { value: parsed.value, alias } : { value: parsed.value });
            }
            if (values.length === 0) return 'Add at least one value, one per line';
            draft.allowed = { kind: 'list', values };
        } else if (shownKind === 'range') {
            const bounds: { min?: number | string; max?: number | string; step?: number } = {};
            const typed = [
                ['min', minText, 'Minimum'],
                ['max', maxText, 'Maximum'],
                ...(numeric ? [['step', stepText, 'Step']] : []),
            ] as const;
            for (const [key, input, what] of typed) {
                if (input.trim() === '') continue;
                const parsed =
                    key === 'step'
                        ? parseParameterInput({ ...draft, dataType: 'float' }, input)
                        : parseParameterInput(draft, input);
                if (!parsed.ok) return `${what}: ${parsed.error}`;
                if (typeof parsed.value === 'number' || typeof parsed.value === 'string') {
                    (bounds as Record<string, number | string>)[key] = parsed.value;
                }
            }
            if (bounds.step !== undefined && !(bounds.step > 0)) return 'The step must be above 0';
            if (bounds.min !== undefined && bounds.max !== undefined && bounds.min > bounds.max) {
                return 'The minimum is above the maximum';
            }
            draft.allowed = { kind: 'range', ...bounds };
        }

        let value: Scalar;
        if (draft.allowed.kind === 'list' && valueText.trim() === '') {
            value = draft.allowed.values[0].value;
        } else {
            const parsed = parse(valueText, 'Current value');
            if ('error' in parsed) return parsed.error;
            value = parsed.value;
        }
        const allowed = allowedValue(draft, value);
        if (allowed.ok) value = allowed.value;
        else if (draft.allowed.kind === 'list') value = draft.allowed.values[0].value;
        else return `Current value: ${allowed.error}`;
        return { ...draft, value };
    }

    const built = build();
    const problem = typeof built === 'string' ? built : undefined;

    function submit() {
        if (typeof built === 'string') return;
        const command = parameter ? replaceParameterCommand(built) : addParameterCommand(built);
        const failed = run(command);
        if (failed) setError(failed);
        else onClose();
    }

    return (
        <Dialog
            title={parameter ? `Edit ${parameter.name}` : 'Create a parameter'}
            submitLabel={parameter ? 'Save' : 'Create'}
            problem={problem ?? error}
            onSubmit={submit}
            onClose={onClose}
            testId="parameter-dialog"
        >
            <FormRow label="Name" htmlFor="param-name" hint="Calcs read it as [Parameters].[Name]">
                <input
                    id="param-name"
                    className="dm-input"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="off"
                />
            </FormRow>
            <FormRow label="Data type" htmlFor="param-type">
                <div className="dm-select">
                    <select
                        id="param-type"
                        value={dataType}
                        onChange={(event) => setDataType(event.target.value as DataType)}
                    >
                        {dataTypes.map((t) => (
                            <option key={t.value} value={t.value}>
                                {t.label}
                            </option>
                        ))}
                    </select>
                </div>
            </FormRow>
            <FormRow label="Allowed">
                <div className="dm-segmented" role="radiogroup" aria-label="Allowed values">
                    {(Object.keys(kindLabels) as AllowedKind[]).map((key) => (
                        <button
                            key={key}
                            type="button"
                            role="radio"
                            aria-checked={shownKind === key}
                            aria-disabled={key === 'range' && !rangeAllowed ? true : undefined}
                            onClick={() => {
                                if (key !== 'range' || rangeAllowed) setKind(key);
                            }}
                        >
                            {kindLabels[key]}
                        </button>
                    ))}
                </div>
            </FormRow>
            {shownKind === 'range' ? (
                <div className="dm-range-row">
                    <FormRow label="Minimum" htmlFor="param-min">
                        <input
                            id="param-min"
                            className="dm-input is-number"
                            value={minText}
                            onChange={(event) => setMinText(event.target.value)}
                            autoComplete="off"
                        />
                    </FormRow>
                    <FormRow label="Maximum" htmlFor="param-max">
                        <input
                            id="param-max"
                            className="dm-input is-number"
                            value={maxText}
                            onChange={(event) => setMaxText(event.target.value)}
                            autoComplete="off"
                        />
                    </FormRow>
                    {numeric ? (
                        <FormRow label="Step" htmlFor="param-step">
                            <input
                                id="param-step"
                                className="dm-input is-number"
                                value={stepText}
                                onChange={(event) => setStepText(event.target.value)}
                                autoComplete="off"
                            />
                        </FormRow>
                    ) : null}
                </div>
            ) : null}
            {shownKind === 'list' ? (
                <FormRow
                    label="Values"
                    htmlFor="param-list"
                    hint="One per line. Add “= Name” to show a name."
                >
                    <textarea
                        id="param-list"
                        className="dm-input is-area"
                        rows={4}
                        value={listLines}
                        onChange={(event) => setListLines(event.target.value)}
                    />
                </FormRow>
            ) : null}
            <FormRow label="Current value" htmlFor="param-value">
                <input
                    id="param-value"
                    className="dm-input"
                    value={valueText}
                    onChange={(event) => setValueText(event.target.value)}
                    autoComplete="off"
                />
            </FormRow>
        </Dialog>
    );
}

function freeName(parameters: Parameter[]): string {
    let n = 1;
    while (parameters.some((p) => p.name.toLowerCase() === `parameter ${n}`)) n++;
    return `Parameter ${n}`;
}
