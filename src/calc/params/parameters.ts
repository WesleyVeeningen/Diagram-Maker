// Parameters (calculations.md §5): workbook-wide, single-valued variables. Their current value
// goes into SQL as a typed literal, so changing one is a spec change and a recompile
// (architecture.md §7.6). This file reads values where the spec allows a ParameterRef (Top N,
// bin size, set conditions, reference lines) and checks what a control may set.
import type { AnalyticsValue, Parameter, ParameterRef, Scalar } from '../../spec/index.ts';

export type Resolved<T> = { ok: true; value: T } | { ok: false; error: string };

export function isParameterRef(value: unknown): value is ParameterRef {
    return typeof value === 'object' && value !== null && 'parameter' in value;
}

export function findParameter(parameters: Parameter[], id: string): Parameter | undefined {
    return parameters.find((parameter) => parameter.id === id);
}

// A number typed in the spec, or the current value of the parameter it points at
export function resolveNumber(
    value: number | ParameterRef,
    parameters: Parameter[],
): Resolved<number> {
    if (!isParameterRef(value)) return { ok: true, value };
    const parameter = findParameter(parameters, value.parameter);
    if (!parameter) return { ok: false, error: `Parameter "${value.parameter}" doesn't exist` };
    if (typeof parameter.value !== 'number' || !Number.isFinite(parameter.value)) {
        return { ok: false, error: `Parameter "${parameter.name}" doesn't hold a number` };
    }
    return { ok: true, value: parameter.value };
}

// A count, like the N of Top N: a parameter's value is rounded down to a whole number
export function resolveCount(
    value: number | ParameterRef,
    parameters: Parameter[],
): Resolved<number> {
    const resolved = resolveNumber(value, parameters);
    if (!resolved.ok) return resolved;
    const n = Math.floor(resolved.value);
    if (n < 0) return { ok: false, error: `N can't be negative (${resolved.value})` };
    return { ok: true, value: n };
}

// The value a reference line, band or distribution is drawn at, when it doesn't depend on
// the marks. Measure-based values are computed by the renderer's analytics (#29).
export function analyticsConstant(
    value: AnalyticsValue,
    parameters: Parameter[],
): Resolved<number> | undefined {
    if (value.source === 'constant') return { ok: true, value: value.value };
    if (value.source === 'parameter')
        return resolveNumber({ parameter: value.parameter }, parameters);
    return undefined;
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

function fitsType(value: Scalar, dataType: Parameter['dataType']): boolean {
    if (value === null) return true;
    switch (dataType) {
        case 'string':
            return typeof value === 'string';
        case 'boolean':
            return typeof value === 'boolean';
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value);
        case 'float':
            return typeof value === 'number' && Number.isFinite(value);
        case 'date':
            return typeof value === 'string' && isoDate.test(value);
        case 'datetime':
            return typeof value === 'string' && (isoDateTime.test(value) || isoDate.test(value));
    }
}

// What a control typed or picked, turned into the parameter's type. Text from an input box
// comes in as a string; numbers are parsed, booleans read as true/false.
export function parseParameterInput(parameter: Parameter, input: string): Resolved<Scalar> {
    const text = input.trim();
    switch (parameter.dataType) {
        case 'string':
            return { ok: true, value: input };
        case 'boolean':
            if (/^(true|false)$/i.test(text)) return { ok: true, value: /^true$/i.test(text) };
            return { ok: false, error: 'Use true or false' };
        case 'integer':
        case 'float': {
            const value = Number(text);
            if (text === '' || !Number.isFinite(value)) return { ok: false, error: 'Not a number' };
            if (parameter.dataType === 'integer' && !Number.isInteger(value)) {
                return { ok: false, error: 'Use a whole number' };
            }
            return { ok: true, value };
        }
        case 'date':
            if (isoDate.test(text)) return { ok: true, value: text };
            return { ok: false, error: 'Use a date like 2024-02-29' };
        case 'datetime':
            if (isoDateTime.test(text) || isoDate.test(text)) return { ok: true, value: text };
            return { ok: false, error: 'Use a date and time like 2024-02-29T13:05' };
    }
}

// Snap a number onto a range: the nearest step counted from min that lies inside min..max
function snapToRange(
    value: number,
    range: { min?: number | string; max?: number | string; step?: number },
): number {
    const min = typeof range.min === 'number' ? range.min : undefined;
    const max = typeof range.max === 'number' ? range.max : undefined;
    const clamp = (n: number) => Math.min(max ?? n, Math.max(min ?? n, n));
    let snapped = clamp(value);
    if (range.step !== undefined) {
        const base = min ?? 0;
        const steps = Math.round((snapped - base) / range.step);
        // A max that isn't on a step: the last step below it
        const lastStep = max === undefined ? steps : Math.floor((max - base) / range.step);
        snapped = base + Math.min(steps, lastStep) * range.step;
        // Floating steps like 0.1 leave noise in the last digits
        snapped = Number(snapped.toPrecision(12));
    }
    return snapped;
}

// The value a control may actually set: of the parameter's type, in its list or snapped onto
// its range. Errors read as a short sentence for the control.
export function allowedValue(parameter: Parameter, value: Scalar): Resolved<Scalar> {
    if (!fitsType(value, parameter.dataType)) {
        return { ok: false, error: `Not a ${parameter.dataType}` };
    }
    const { allowed } = parameter;
    if (allowed.kind === 'list') {
        const listed = allowed.values.some((entry) => entry.value === value);
        return listed ? { ok: true, value } : { ok: false, error: 'Not one of the listed values' };
    }
    if (allowed.kind === 'range' && value !== null) {
        if (typeof value === 'number') {
            const snapped = snapToRange(value, allowed);
            return {
                ok: true,
                value: parameter.dataType === 'integer' ? Math.round(snapped) : snapped,
            };
        }
        // Dates: ISO strings compare in calendar order
        const { min, max } = allowed;
        if (typeof min === 'string' && value < min) return { ok: true, value: min };
        if (typeof max === 'string' && value > max) return { ok: true, value: max };
    }
    return { ok: true, value };
}

// Text for a parameter's value in a control or caption: the list alias when there is one
export function displayValue(parameter: Parameter, value: Scalar = parameter.value): string {
    if (parameter.allowed.kind === 'list') {
        const entry = parameter.allowed.values.find((candidate) => candidate.value === value);
        if (entry?.alias) return entry.alias;
    }
    if (value === null) return 'Null';
    return String(value);
}

// The kind of control a parameter gets on the canvas
export type ParameterControl = 'list' | 'slider' | 'toggle' | 'input';

export function controlFor(parameter: Parameter): ParameterControl {
    if (parameter.allowed.kind === 'list') return 'list';
    if (parameter.dataType === 'boolean') return 'toggle';
    const { allowed } = parameter;
    const numeric = parameter.dataType === 'integer' || parameter.dataType === 'float';
    if (
        numeric &&
        allowed.kind === 'range' &&
        typeof allowed.min === 'number' &&
        typeof allowed.max === 'number'
    ) {
        return 'slider';
    }
    return 'input';
}

// A parameter name is how calcs refer to it ([Parameters].[Top N]), so it must be unique
export function parameterNameError(
    parameters: Parameter[],
    name: string,
    exceptId?: string,
): string | undefined {
    const trimmed = name.trim();
    if (!trimmed) return 'Give the parameter a name';
    if (/[[\]]/.test(trimmed)) return 'Names can’t contain [ or ]';
    const lower = trimmed.toLowerCase();
    const clash = parameters.some((p) => p.id !== exceptId && p.name.toLowerCase() === lower);
    return clash ? `A parameter called “${trimmed}” already exists` : undefined;
}
