// The controls that edit one filter condition. They are controlled and keep no spec state of
// their own, so the dialog (which edits a draft) and the quick filters (which dispatch right
// away) share them. `live` marks changes made while the user is still dragging or typing.
import { useId, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
    type Aggregation,
    type DataSource,
    type DateTrunc,
    type Scalar,
} from '../../spec/index.ts';
import { aggregationLabels } from '../labels.ts';
import type { Domain } from './domain.ts';
import {
    describeCondition,
    formatValue,
    keepAll,
    keepNone,
    keepOnly,
    keptMembers,
    relativePreview,
    toggleMember,
    today,
    type CompareCondition,
    type FormulaCondition,
    type ListCondition,
    type RangeCondition,
    type RangeType,
    type RelativeDateCondition,
    type SpecialCondition,
    type TopNCondition,
    type WildcardCondition,
} from './model.ts';

interface ControlProps<C> {
    condition: C;
    onChange(condition: C, live?: boolean): void;
    // The quick filter card: fewer options, less room
    compact?: boolean;
}

// ---------------------------------------------------------------------------------------
// A text or number box that only commits on Enter or blur, so typing "1000" is one change
// ---------------------------------------------------------------------------------------

function CommitInput({
    value,
    onCommit,
    type = 'text',
    ...rest
}: {
    value: string;
    onCommit(value: string): void;
    type?: 'text' | 'number' | 'date';
    'aria-label'?: string;
    id?: string;
    min?: number;
    placeholder?: string;
}) {
    const [draft, setDraft] = useState<string | undefined>(undefined);
    const shown = draft ?? value;
    const commit = () => {
        if (draft !== undefined && draft !== value) onCommit(draft);
        setDraft(undefined);
    };
    return (
        <input
            {...rest}
            className="dm-input"
            type={type}
            value={shown}
            onChange={(event) => {
                // A date picker changes in one step: commit right away
                if (type === 'date') onCommit(event.target.value);
                else setDraft(event.target.value);
            }}
            onBlur={commit}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    commit();
                }
                if (event.key === 'Escape' && draft !== undefined) {
                    // Throw the edit away, but don't close the dialog around it
                    event.stopPropagation();
                    event.preventDefault();
                    setDraft(undefined);
                }
            }}
        />
    );
}

function Select<T extends string>({
    value,
    options,
    onChange,
    label,
}: {
    value: T;
    options: { value: T; label: string }[];
    onChange(value: T): void;
    label: string;
}) {
    return (
        <span className="dm-select dm-filter-select">
            <select
                aria-label={label}
                value={value}
                onChange={(e) => onChange(e.target.value as T)}
            >
                {options.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </select>
        </span>
    );
}

// ---------------------------------------------------------------------------------------
// List: a checkbox per member. Checked means kept.
// ---------------------------------------------------------------------------------------

function memberKey(value: Scalar): string {
    return value === null ? 'null' : `${typeof value}:${String(value)}`;
}

export function ListControl({
    condition,
    onChange,
    domain,
    compact,
    plain = false,
}: ControlProps<ListCondition> & { domain: Domain; plain?: boolean }) {
    const [search, setSearch] = useState('');
    const kept = useMemo(
        () => new Set(keptMembers(condition, domain.members).map(memberKey)),
        [condition, domain.members],
    );
    const needle = search.trim().toLowerCase();
    const shown = needle
        ? domain.members.filter((value) => formatValue(value, plain).toLowerCase().includes(needle))
        : domain.members;

    if (domain.status === 'loading' || domain.status === 'none') {
        return <p className="dm-filter-note">Loading values…</p>;
    }
    if (domain.status === 'failed') {
        return (
            <p className="dm-filter-note">
                Couldn’t read the values. Keeps: {describeCondition(condition)}
            </p>
        );
    }

    return (
        <div className="dm-filter-list" data-compact={compact ? '' : undefined}>
            {domain.members.length > 8 ? (
                <input
                    className="dm-input"
                    type="search"
                    placeholder="Search"
                    aria-label="Search values"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                />
            ) : null}
            <div className="dm-filter-list-tools">
                <button type="button" className="dm-link" onClick={() => onChange(keepAll())}>
                    All
                </button>
                <button type="button" className="dm-link" onClick={() => onChange(keepNone())}>
                    None
                </button>
                <span className="dm-filter-count">
                    {kept.size} of {domain.members.length}
                    {domain.truncated ? '+' : ''}
                </span>
            </div>
            <ul className="dm-filter-members" role="list">
                {shown.map((value) => {
                    const key = memberKey(value);
                    const text = formatValue(value, plain);
                    return (
                        <li key={key} className="dm-filter-member">
                            <label>
                                <input
                                    type="checkbox"
                                    checked={kept.has(key)}
                                    onChange={() => onChange(toggleMember(condition, value))}
                                />
                                <span className={value === null ? 'is-null' : undefined}>
                                    {text}
                                </span>
                            </label>
                            <button
                                type="button"
                                className="dm-filter-only"
                                aria-label={`Only ${text}`}
                                onClick={() => onChange(keepOnly([value]))}
                            >
                                Only
                            </button>
                        </li>
                    );
                })}
                {shown.length === 0 ? <li className="dm-filter-note">No matches</li> : null}
            </ul>
            {domain.truncated ? (
                <p className="dm-filter-note">
                    Showing the first {domain.members.length.toLocaleString('en-US')} values. Use
                    Wildcard or Condition for the rest.
                </p>
            ) : null}
        </div>
    );
}

// ---------------------------------------------------------------------------------------
// Range: a slider with two thumbs, and a box for each end
// ---------------------------------------------------------------------------------------

const DAY = 86_400_000;

// Slider positions are numbers: dates are days since 1970
function toPosition(value: number | string, type: RangeType): number | undefined {
    if (type === 'number') return typeof value === 'number' ? value : Number(value);
    if (typeof value !== 'string') return undefined;
    const time = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(time) ? undefined : Math.floor(time / DAY);
}

function fromPosition(position: number, type: RangeType, end: 'min' | 'max'): number | string {
    if (type === 'number') return position;
    const day = new Date(position * DAY).toISOString().slice(0, 10);
    // A date-time range ends at the end of its last day
    return type === 'datetime' && end === 'max' ? `${day}T23:59:59` : day;
}

// A step that gives the slider about 200 positions, on a round number
function niceStep(span: number): number {
    if (span <= 0) return 1;
    const raw = span / 200;
    const power = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map((m) => m * power).find((step) => step >= raw) ?? power;
}

function showBound(value: number | string | undefined, type: RangeType): string {
    if (value === undefined) return '';
    if (type === 'number') return String(value);
    return String(value).slice(0, 10);
}

export function RangeControl({
    condition,
    onChange,
    domain,
    type,
    compact,
}: ControlProps<RangeCondition> & { domain: Domain; type: RangeType }) {
    const id = useId();
    if (typeof condition.min === 'object' || typeof condition.max === 'object') {
        // A parameter decides this bound: nothing to drag
        return <p className="dm-filter-note">{describeCondition(condition)}</p>;
    }

    const low = domain.min !== undefined ? toPosition(domain.min, type) : undefined;
    const high = domain.max !== undefined ? toPosition(domain.max, type) : undefined;
    const ready = low !== undefined && high !== undefined && high > low;
    const step = type === 'number' && ready ? niceStep(high - low) : 1;
    // The slider's ends, out to round numbers so every value fits
    const start = ready ? Math.floor(low / step) * step : 0;
    const stop = ready ? Math.ceil(high / step) * step : 1;
    const minAt = condition.min !== undefined ? (toPosition(condition.min, type) ?? start) : start;
    const maxAt = condition.max !== undefined ? (toPosition(condition.max, type) ?? stop) : stop;

    // Dragging a thumb to its end drops that bound, so values outside today's range still pass
    function slide(end: 'min' | 'max', position: number) {
        const next = { ...condition };
        if (end === 'min') {
            const at = Math.min(position, maxAt);
            next.min = at <= start ? undefined : fromPosition(at, type, 'min');
        } else {
            const at = Math.max(position, minAt);
            next.max = at >= stop ? undefined : fromPosition(at, type, 'max');
        }
        onChange(next, true);
    }

    function typed(end: 'min' | 'max', text: string) {
        const next = { ...condition };
        const trimmed = text.trim();
        if (trimmed === '') next[end] = undefined;
        else if (type === 'number') {
            const value = Number(trimmed);
            if (Number.isNaN(value)) return;
            next[end] = value;
        } else next[end] = fromPosition(toPosition(trimmed, type) ?? 0, type, end);
        onChange(next);
    }

    const percent = (position: number) =>
        ready ? ((Math.min(Math.max(position, start), stop) - start) / (stop - start)) * 100 : 0;
    const boxType = type === 'number' ? 'number' : 'date';

    return (
        <div className="dm-filter-range" data-compact={compact ? '' : undefined}>
            <div className="dm-filter-bounds">
                <label htmlFor={`${id}-min`} className="dm-visually-hidden">
                    Minimum
                </label>
                <CommitInput
                    id={`${id}-min`}
                    type={boxType}
                    value={showBound(condition.min, type)}
                    placeholder={ready ? showBound(fromPosition(start, type, 'min'), type) : 'Min'}
                    onCommit={(text) => typed('min', text)}
                />
                <span className="dm-filter-dash" aria-hidden="true">
                    –
                </span>
                <label htmlFor={`${id}-max`} className="dm-visually-hidden">
                    Maximum
                </label>
                <CommitInput
                    id={`${id}-max`}
                    type={boxType}
                    value={showBound(condition.max, type)}
                    placeholder={ready ? showBound(fromPosition(stop, type, 'min'), type) : 'Max'}
                    onCommit={(text) => typed('max', text)}
                />
            </div>
            {ready ? (
                <div
                    className="dm-range"
                    style={
                        {
                            '--from': `${percent(minAt)}%`,
                            '--to': `${percent(maxAt)}%`,
                        } as CSSProperties
                    }
                >
                    <div className="dm-range-track" aria-hidden="true" />
                    <input
                        type="range"
                        aria-label="Minimum"
                        min={start}
                        max={stop}
                        step={step}
                        value={minAt}
                        onChange={(event) => slide('min', Number(event.target.value))}
                    />
                    <input
                        type="range"
                        aria-label="Maximum"
                        min={start}
                        max={stop}
                        step={step}
                        value={maxAt}
                        onChange={(event) => slide('max', Number(event.target.value))}
                    />
                </div>
            ) : domain.status === 'loading' ? (
                <p className="dm-filter-note">Loading the range…</p>
            ) : null}
            {!compact ? (
                <label className="dm-filter-check">
                    <input
                        type="checkbox"
                        checked={condition.includeNull}
                        onChange={(event) =>
                            onChange({ ...condition, includeNull: event.target.checked })
                        }
                    />
                    Include null values
                </label>
            ) : null}
        </div>
    );
}

// ---------------------------------------------------------------------------------------
// Wildcard: a text match
// ---------------------------------------------------------------------------------------

const wildcardModes: { value: WildcardCondition['mode']; label: string }[] = [
    { value: 'contains', label: 'Contains' },
    { value: 'startsWith', label: 'Starts with' },
    { value: 'endsWith', label: 'Ends with' },
    { value: 'exact', label: 'Is exactly' },
];

export function WildcardControl({ condition, onChange, compact }: ControlProps<WildcardCondition>) {
    return (
        <div className="dm-filter-wildcard">
            <Select
                label="Match"
                value={condition.mode}
                options={wildcardModes}
                onChange={(mode) => onChange({ ...condition, mode })}
            />
            <input
                className="dm-input"
                type="text"
                aria-label="Match value"
                placeholder="Type to match"
                value={condition.pattern}
                onChange={(event) => onChange({ ...condition, pattern: event.target.value }, true)}
            />
            {!compact ? (
                <label className="dm-filter-check">
                    <input
                        type="checkbox"
                        checked={condition.exclude}
                        onChange={(event) =>
                            onChange({ ...condition, exclude: event.target.checked })
                        }
                    />
                    Exclude the matches
                </label>
            ) : null}
        </div>
    );
}

// ---------------------------------------------------------------------------------------
// Relative dates
// ---------------------------------------------------------------------------------------

const units: { value: DateTrunc; one: string; many: string }[] = [
    { value: 'year', one: 'year', many: 'years' },
    { value: 'quarter', one: 'quarter', many: 'quarters' },
    { value: 'month', one: 'month', many: 'months' },
    { value: 'week', one: 'week', many: 'weeks' },
    { value: 'day', one: 'day', many: 'days' },
];

type RelativeMode = RelativeDateCondition['mode'];

function modeLabel(mode: RelativeMode, unit: DateTrunc): string {
    const name = units.find((u) => u.value === unit) ?? { one: unit, many: `${unit}s` };
    switch (mode) {
        case 'previous':
            return `Previous ${name.one}`;
        case 'this':
            return `This ${name.one}`;
        case 'next':
            return `Next ${name.one}`;
        case 'toDate':
            return `${name.one[0].toUpperCase()}${name.one.slice(1)} to date`;
        case 'lastN':
            return `Last N ${name.many}`;
        case 'nextN':
            return `Next N ${name.many}`;
    }
}

const modes: RelativeMode[] = ['previous', 'this', 'next', 'toDate', 'lastN', 'nextN'];

export function RelativeDateControl({
    condition,
    onChange,
    compact,
    weekStart,
}: ControlProps<RelativeDateCondition> & { weekStart: 'sunday' | 'monday' }) {
    const name = useId();
    const shownUnits = units.some((u) => u.value === condition.unit)
        ? units
        : [...units, { value: condition.unit, one: condition.unit, many: `${condition.unit}s` }];
    const needsN = condition.mode === 'lastN' || condition.mode === 'nextN';
    const preview = relativePreview(condition, today(), weekStart);
    const setMode = (mode: RelativeMode) =>
        onChange({
            ...condition,
            mode,
            n: mode === 'lastN' || mode === 'nextN' ? (condition.n ?? 3) : condition.n,
        });

    return (
        <div className="dm-filter-relative">
            {compact ? (
                <Select
                    label="Unit"
                    value={condition.unit}
                    options={shownUnits.map((u) => ({ value: u.value, label: u.many }))}
                    onChange={(unit) => onChange({ ...condition, unit })}
                />
            ) : (
                <div className="dm-segmented" role="radiogroup" aria-label="Unit">
                    {shownUnits.map((u) => (
                        <button
                            key={u.value}
                            type="button"
                            role="radio"
                            aria-checked={condition.unit === u.value}
                            onClick={() => onChange({ ...condition, unit: u.value })}
                        >
                            {u.many[0].toUpperCase()}
                            {u.many.slice(1)}
                        </button>
                    ))}
                </div>
            )}
            {compact ? (
                <Select
                    label="Period"
                    value={condition.mode}
                    options={modes.map((mode) => ({
                        value: mode,
                        label: modeLabel(mode, condition.unit),
                    }))}
                    onChange={setMode}
                />
            ) : (
                <fieldset className="dm-filter-modes">
                    <legend className="dm-visually-hidden">Period</legend>
                    {modes.map((mode) => (
                        <label key={mode} className="dm-filter-check">
                            <input
                                type="radio"
                                name={name}
                                checked={condition.mode === mode}
                                onChange={() => setMode(mode)}
                            />
                            {modeLabel(mode, condition.unit)}
                        </label>
                    ))}
                </fieldset>
            )}
            {needsN ? (
                <label className="dm-filter-field">
                    <span>N</span>
                    <CommitInput
                        type="number"
                        min={1}
                        value={String(condition.n ?? 1)}
                        onCommit={(text) => {
                            const n = Math.round(Number(text));
                            if (Number.isFinite(n) && n >= 1) onChange({ ...condition, n });
                        }}
                    />
                </label>
            ) : null}
            {preview ? <p className="dm-filter-note">{preview}</p> : null}
            {!compact ? (
                <label className="dm-filter-check">
                    <input
                        type="checkbox"
                        checked={condition.includeNull}
                        onChange={(event) =>
                            onChange({ ...condition, includeNull: event.target.checked })
                        }
                    />
                    Include null values
                </label>
            ) : null}
        </div>
    );
}

// ---------------------------------------------------------------------------------------
// Condition and Top: keep members by an aggregate
// ---------------------------------------------------------------------------------------

const rankAggregations: Aggregation[] = ['sum', 'avg', 'median', 'min', 'max', 'count', 'countd'];

function MeasurePicker({
    dataSource,
    by,
    aggregation,
    onChange,
}: {
    dataSource: DataSource;
    by: string;
    aggregation: Aggregation;
    onChange(by: string, aggregation: Aggregation): void;
}) {
    const measures = dataSource.fields.filter((field) => field.role === 'measure' && !field.hidden);
    const options = measures.map((field) => ({ value: field.id, label: field.name }));
    if (!options.some((option) => option.value === by))
        options.unshift({ value: by, label: by || 'Pick a field' });
    return (
        <>
            <Select
                label="Aggregation"
                value={aggregation}
                options={rankAggregations.map((value) => ({
                    value,
                    label: aggregationLabels[value].name,
                }))}
                onChange={(next) => onChange(by, next)}
            />
            <Select
                label="Field"
                value={by}
                options={options}
                onChange={(next) => onChange(next, aggregation)}
            />
        </>
    );
}

const comparisons: { value: CompareCondition['op']; label: string }[] = [
    { value: '>=', label: '≥' },
    { value: '>', label: '>' },
    { value: '=', label: '=' },
    { value: '<>', label: '≠' },
    { value: '<=', label: '≤' },
    { value: '<', label: '<' },
];

export function CompareControl({
    condition,
    onChange,
    dataSource,
}: ControlProps<CompareCondition> & { dataSource: DataSource }) {
    return (
        <div className="dm-filter-rank">
            <span className="dm-filter-lead">Keep members where</span>
            <div className="dm-filter-row">
                <MeasurePicker
                    dataSource={dataSource}
                    by={condition.by}
                    aggregation={condition.aggregation}
                    onChange={(by, aggregation) => onChange({ ...condition, by, aggregation })}
                />
            </div>
            <div className="dm-filter-row">
                <Select
                    label="Comparison"
                    value={condition.op}
                    options={comparisons}
                    onChange={(op) => onChange({ ...condition, op })}
                />
                {typeof condition.value === 'number' ? (
                    <CommitInput
                        type="number"
                        aria-label="Value"
                        value={String(condition.value)}
                        onCommit={(text) => {
                            const value = Number(text);
                            if (text.trim() !== '' && Number.isFinite(value))
                                onChange({ ...condition, value });
                        }}
                    />
                ) : (
                    <span className="dm-filter-note">[{condition.value.parameter}]</span>
                )}
            </div>
        </div>
    );
}

export function TopControl({
    condition,
    onChange,
    dataSource,
}: ControlProps<TopNCondition> & { dataSource: DataSource }) {
    return (
        <div className="dm-filter-rank">
            <div className="dm-filter-row">
                <Select
                    label="Direction"
                    value={condition.direction}
                    options={[
                        { value: 'top', label: 'Top' },
                        { value: 'bottom', label: 'Bottom' },
                    ]}
                    onChange={(direction) => onChange({ ...condition, direction })}
                />
                {typeof condition.n === 'number' ? (
                    <CommitInput
                        type="number"
                        min={1}
                        aria-label="How many"
                        value={String(condition.n)}
                        onCommit={(text) => {
                            const n = Math.round(Number(text));
                            if (Number.isFinite(n) && n >= 1) onChange({ ...condition, n });
                        }}
                    />
                ) : (
                    <span className="dm-filter-note">[{condition.n.parameter}]</span>
                )}
            </div>
            <span className="dm-filter-lead">by</span>
            <div className="dm-filter-row">
                <MeasurePicker
                    dataSource={dataSource}
                    by={condition.by}
                    aggregation={condition.aggregation}
                    onChange={(by, aggregation) => onChange({ ...condition, by, aggregation })}
                />
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------------------
// Special and formula
// ---------------------------------------------------------------------------------------

export function SpecialControl({ condition, onChange }: ControlProps<SpecialCondition>) {
    const name = useId();
    const choices: { value: SpecialCondition['keep']; label: string }[] = [
        { value: 'nonNull', label: 'Non-null values' },
        { value: 'null', label: 'Null values' },
    ];
    return (
        <fieldset className="dm-filter-modes">
            <legend className="dm-visually-hidden">Keep</legend>
            {choices.map((choice) => (
                <label key={choice.value} className="dm-filter-check">
                    <input
                        type="radio"
                        name={name}
                        checked={condition.keep === choice.value}
                        onChange={() => onChange({ ...condition, keep: choice.value })}
                    />
                    {choice.label}
                </label>
            ))}
        </fieldset>
    );
}

// A true/false calculation per member, like SUM([Profit]) > 0
export function FormulaControl({ condition, onChange }: ControlProps<FormulaCondition>) {
    const id = useId();
    return (
        <div className="dm-filter-rank">
            <label className="dm-filter-lead" htmlFor={id}>
                Keep members where this is true
            </label>
            <textarea
                id={id}
                className="dm-input dm-filter-formula"
                spellCheck={false}
                rows={3}
                value={condition.formula}
                onChange={(event) => onChange({ ...condition, formula: event.target.value }, true)}
            />
        </div>
    );
}
