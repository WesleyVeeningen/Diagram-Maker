// The parameter controls next to the sheet: a slider for a number range, a list, a true/false
// switch, or a box to type in. A new value is a spec change, so the view recompiles and
// queries again, and a slider drag is one undo step.
import './data-pane.css';
import { useState } from 'react';
import {
    allowedValue,
    controlFor,
    displayValue,
    parseParameterInput,
} from '../../calc/params/index.ts';
import type { Parameter, Scalar } from '../../spec/index.ts';
import { useEditor } from '../context.ts';
import { parameterValueCommand } from './commands.ts';
import { useRunCommand } from './run.ts';

function Slider({ parameter, onChange }: { parameter: Parameter; onChange(v: Scalar): void }) {
    const allowed = parameter.allowed as Extract<Parameter['allowed'], { kind: 'range' }>;
    const value = typeof parameter.value === 'number' ? parameter.value : Number(allowed.min);
    return (
        <div className="dm-param-slider">
            <input
                type="range"
                min={allowed.min}
                max={allowed.max}
                step={allowed.step ?? (parameter.dataType === 'integer' ? 1 : 'any')}
                value={value}
                aria-label={parameter.name}
                aria-valuetext={displayValue(parameter)}
                onChange={(event) => onChange(Number(event.target.value))}
            />
            <output className="dm-param-value">{displayValue(parameter)}</output>
        </div>
    );
}

function ListControl({ parameter, onChange }: { parameter: Parameter; onChange(v: Scalar): void }) {
    const allowed = parameter.allowed as Extract<Parameter['allowed'], { kind: 'list' }>;
    const index = allowed.values.findIndex((entry) => entry.value === parameter.value);
    return (
        <div className="dm-select">
            <select
                aria-label={parameter.name}
                value={String(index)}
                onChange={(event) => onChange(allowed.values[Number(event.target.value)].value)}
            >
                {index === -1 ? <option value="-1">{displayValue(parameter)}</option> : null}
                {allowed.values.map((entry, i) => (
                    <option key={i} value={String(i)}>
                        {displayValue(parameter, entry.value)}
                    </option>
                ))}
            </select>
        </div>
    );
}

function Toggle({ parameter, onChange }: { parameter: Parameter; onChange(v: Scalar): void }) {
    return (
        <div className="dm-segmented" role="radiogroup" aria-label={parameter.name}>
            {[true, false].map((option) => (
                <button
                    key={String(option)}
                    type="button"
                    role="radio"
                    aria-checked={parameter.value === option}
                    onClick={() => onChange(option)}
                >
                    {option ? 'True' : 'False'}
                </button>
            ))}
        </div>
    );
}

// Typed values are checked on Enter or when the box loses focus
function InputControl({
    parameter,
    onChange,
}: {
    parameter: Parameter;
    onChange(v: Scalar): void;
}) {
    const [draft, setDraft] = useState<string>();
    const [error, setError] = useState<string>();
    const shown = draft ?? displayValue(parameter);

    function commit() {
        if (draft === undefined) return;
        const parsed = parseParameterInput(parameter, draft);
        const allowed = parsed.ok ? allowedValue(parameter, parsed.value) : parsed;
        if (!allowed.ok) {
            setError(allowed.error);
            return;
        }
        setError(undefined);
        setDraft(undefined);
        onChange(allowed.value);
    }

    return (
        <>
            <input
                className="dm-input"
                aria-label={parameter.name}
                aria-invalid={error ? true : undefined}
                value={shown}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                    if (event.key === 'Enter') commit();
                    if (event.key === 'Escape') {
                        setDraft(undefined);
                        setError(undefined);
                    }
                }}
            />
            {error ? <p className="dm-form-hint is-error">{error}</p> : null}
        </>
    );
}

export function ParameterControl({ parameter }: { parameter: Parameter }) {
    const run = useRunCommand();
    const onChange = (value: Scalar) => {
        const allowed = allowedValue(parameter, value);
        if (allowed.ok) run(parameterValueCommand(parameter, allowed.value));
    };
    const control = controlFor(parameter);
    return (
        <section
            className="dm-param-card"
            aria-label={`${parameter.name} control`}
            data-testid={`parameter-${parameter.id}`}
        >
            <h3 className="dm-param-name">{parameter.name}</h3>
            {control === 'slider' ? <Slider parameter={parameter} onChange={onChange} /> : null}
            {control === 'list' ? <ListControl parameter={parameter} onChange={onChange} /> : null}
            {control === 'toggle' ? <Toggle parameter={parameter} onChange={onChange} /> : null}
            {control === 'input' ? (
                <InputControl
                    key={String(parameter.value)}
                    parameter={parameter}
                    onChange={onChange}
                />
            ) : null}
        </section>
    );
}

// Every parameter of the workbook, beside the sheet. Nothing when there are none.
export function ParameterControls() {
    const parameters = useEditor((s) => s.workbook.parameters);
    if (parameters.length === 0) return null;
    return (
        <aside className="dm-params" aria-label="Parameters">
            {parameters.map((parameter) => (
                <ParameterControl key={parameter.id} parameter={parameter} />
            ))}
        </aside>
    );
}
