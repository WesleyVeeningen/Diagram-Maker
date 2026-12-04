// What the filter dialog and the quick filters show for a filter, and how a choice on screen
// becomes a filter condition. Pure, no React, so every rule here has a unit test.
import {
    findField,
    isDateType,
    type Aggregation,
    type DataSource,
    type DataType,
    type DateOption,
    type DateTrunc,
    type Field,
    type Filter,
    type FilterCondition,
    type Scalar,
} from '../../spec/index.ts';
import { formatIso, parseIso, relativeDateRange } from '../../compiler/index.ts';
import { aggregationLabels } from '../labels.ts';

type Condition<K extends FilterCondition['kind']> = Extract<FilterCondition, { kind: K }>;
export type ListCondition = Condition<'list'>;
export type RangeCondition = Condition<'range'>;
export type WildcardCondition = Condition<'wildcard'>;
export type RelativeDateCondition = Condition<'relativeDate'>;
export type TopNCondition = Condition<'topN'>;
export type CompareCondition = Condition<'compare'>;
export type SpecialCondition = Condition<'special'>;
export type FormulaCondition = Condition<'formula'>;

// - values: a dimension picked by member (list, wildcard, condition, top N)
// - dates: a date as a moment in time (relative dates, a range of dates)
// - measure: an aggregate or a number on "All values" (a range of values)
export type FilterMode = 'values' | 'dates' | 'measure';

export function filterMode(filter: Filter, field: Field | undefined): FilterMode {
    if (filter.stage === 'measure' || filter.aggregation) return 'measure';
    if (field && isDateType(field.dataType) && filter.date?.mode !== 'part') return 'dates';
    if (field?.role === 'measure' && filter.condition.kind === 'range') return 'measure';
    return 'values';
}

export type DialogTab =
    'list' | 'wildcard' | 'condition' | 'top' | 'relative' | 'range' | 'special';

export const tabLabels: Record<DialogTab, string> = {
    list: 'General',
    wildcard: 'Wildcard',
    condition: 'Condition',
    top: 'Top',
    relative: 'Relative dates',
    range: 'Range',
    special: 'Special',
};

export function tabsFor(mode: FilterMode, field: Field | undefined): DialogTab[] {
    // Individual dates are a list, like Tableau's "Individual dates"
    if (mode === 'dates') return ['list', 'relative', 'range', 'special'];
    if (mode === 'measure') return ['range', 'special'];
    const tabs: DialogTab[] = ['list'];
    if (field?.dataType === 'string') tabs.push('wildcard');
    tabs.push('condition', 'top');
    return tabs;
}

// The tab a condition is edited on
export function tabOf(condition: FilterCondition): DialogTab {
    switch (condition.kind) {
        case 'list':
        case 'tuples':
            return 'list';
        case 'wildcard':
            return 'wildcard';
        case 'compare':
        case 'formula':
            return 'condition';
        case 'topN':
            return 'top';
        case 'relativeDate':
            return 'relative';
        case 'range':
            return 'range';
        case 'special':
            return 'special';
    }
}

// The measure a condition or Top N ranks by, when the user hasn't picked one: the first
// visible measure of the data source
function firstMeasure(dataSource: DataSource): Field | undefined {
    return dataSource.fields.find((field) => field.role === 'measure' && !field.hidden);
}

// What a tab starts with when the filter has nothing for it yet
export function defaultCondition(tab: DialogTab, dataSource: DataSource): FilterCondition {
    const measure = firstMeasure(dataSource);
    const by = measure?.id ?? '';
    const aggregation = measure?.defaultAggregation ?? 'sum';
    switch (tab) {
        case 'list':
            return { kind: 'list', values: [], exclude: true };
        case 'wildcard':
            return { kind: 'wildcard', mode: 'contains', pattern: '', exclude: false };
        case 'condition':
            return { kind: 'compare', by, aggregation, op: '>=', value: 0 };
        case 'top':
            return { kind: 'topN', direction: 'top', n: 10, by, aggregation };
        case 'relative':
            return { kind: 'relativeDate', unit: 'month', mode: 'lastN', n: 3, includeNull: false };
        case 'range':
            return { kind: 'range', includeNull: false };
        case 'special':
            return { kind: 'special', keep: 'nonNull' };
    }
}

// ---------------------------------------------------------------------------------------
// The checkbox list
// ---------------------------------------------------------------------------------------

// A filter freshly dropped on Filters keeps everything: an empty exclude list
export function keepsEverything(condition: ListCondition): boolean {
    return condition.exclude && condition.values.length === 0;
}

// Which members are kept, given every member there is
export function keptMembers(condition: ListCondition, domain: Scalar[]): Scalar[] {
    const listed = (value: Scalar) => condition.values.some((member) => member === value);
    return domain.filter((value) => (condition.exclude ? !listed(value) : listed(value)));
}

// Ticking or unticking one member. An include list stays an include list and an exclude
// list stays an exclude list, so members that turn up later are treated the same way.
export function toggleMember(condition: ListCondition, value: Scalar): ListCondition {
    const listed = condition.values.some((member) => member === value);
    const values = listed
        ? condition.values.filter((member) => member !== value)
        : [...condition.values, value];
    return { ...condition, values };
}

// "All": keep everything, members that appear later included. "None": keep nothing.
export function keepAll(): ListCondition {
    return { kind: 'list', values: [], exclude: true };
}

export function keepNone(): ListCondition {
    return { kind: 'list', values: [], exclude: false };
}

// Keep just these members, like clicking "Only" next to one
export function keepOnly(values: Scalar[]): ListCondition {
    return { kind: 'list', values, exclude: false };
}

// ---------------------------------------------------------------------------------------
// Text on screen
// ---------------------------------------------------------------------------------------

// `plain` numbers have no thousands separator: a year reads 2023, not 2,023
export function formatValue(value: Scalar, plain = false): string {
    if (value === null) return 'Null';
    if (typeof value === 'number')
        return value.toLocaleString('en-US', { maximumFractionDigits: 4, useGrouping: !plain });
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    return value;
}

const unitNames: Record<DateTrunc, [string, string]> = {
    year: ['year', 'years'],
    quarter: ['quarter', 'quarters'],
    month: ['month', 'months'],
    week: ['week', 'weeks'],
    day: ['day', 'days'],
    hour: ['hour', 'hours'],
    minute: ['minute', 'minutes'],
    second: ['second', 'seconds'],
};

export function describeRelative(condition: RelativeDateCondition): string {
    const [one, many] = unitNames[condition.unit];
    const n = condition.n ?? 1;
    switch (condition.mode) {
        case 'previous':
            return `Previous ${one}`;
        case 'this':
            return `This ${one}`;
        case 'next':
            return `Next ${one}`;
        case 'lastN':
            return `Last ${n} ${n === 1 ? one : many}`;
        case 'nextN':
            return `Next ${n} ${n === 1 ? one : many}`;
        case 'toDate':
            return `${one[0].toUpperCase()}${one.slice(1)} to date`;
    }
}

function bound(value: RangeCondition['min']): string {
    if (value === undefined) return '';
    if (typeof value === 'object') return `[${value.parameter}]`;
    return formatValue(value);
}

const comparisonText = { '=': '=', '<>': '≠', '<': '<', '<=': '≤', '>': '>', '>=': '≥' };

// One line about what a filter keeps, for the quick filter card and the chip's tooltip
// `date` is the filter's date option: a date part's members are plain numbers
export function describeCondition(
    condition: FilterCondition,
    dataSource?: DataSource,
    date?: DateOption,
): string {
    const fieldName = (id: string) => (dataSource && findField(dataSource, id)?.name) ?? id;
    switch (condition.kind) {
        case 'list': {
            if (keepsEverything(condition)) return 'All';
            if (!condition.exclude && condition.values.length === 0) return 'None';
            const names = condition.values.map((value) =>
                formatValue(value, date?.mode === 'part'),
            );
            const shown =
                names.length > 3
                    ? `${names.slice(0, 3).join(', ')} +${names.length - 3}`
                    : names.join(', ');
            return condition.exclude ? `All except ${shown}` : shown;
        }
        case 'range': {
            const min = bound(condition.min);
            const max = bound(condition.max);
            const text =
                min && max
                    ? `${min} to ${max}`
                    : min
                      ? `At least ${min}`
                      : max
                        ? `At most ${max}`
                        : 'All non-null';
            return condition.includeNull ? `${text}, and null` : text;
        }
        case 'special':
            return condition.keep === 'null' ? 'Null values' : 'Non-null values';
        case 'wildcard': {
            if (condition.pattern === '') return 'All';
            const how = {
                contains: 'Contains',
                startsWith: 'Starts with',
                endsWith: 'Ends with',
                exact: 'Is exactly',
            }[condition.mode];
            return `${condition.exclude ? 'Not: ' : ''}${how} “${condition.pattern}”`;
        }
        case 'relativeDate':
            return describeRelative(condition);
        case 'topN': {
            const n = typeof condition.n === 'number' ? condition.n : `[${condition.n.parameter}]`;
            const by = `${aggregationLabels[condition.aggregation].short}(${fieldName(condition.by)})`;
            return `${condition.direction === 'top' ? 'Top' : 'Bottom'} ${n} by ${by}`;
        }
        case 'compare': {
            const by = `${aggregationLabels[condition.aggregation].short}(${fieldName(condition.by)})`;
            const value =
                typeof condition.value === 'number'
                    ? formatValue(condition.value)
                    : `[${condition.value.parameter}]`;
            return `${by} ${comparisonText[condition.op]} ${value}`;
        }
        case 'formula':
            return condition.formula;
        case 'tuples':
            return `${condition.values.length} selected ${condition.values.length === 1 ? 'mark' : 'marks'}`;
    }
}

// The filter's name on screen: "Region", "YEAR(Order Date)", "SUM(Sales)"
export function filterTitle(filter: Filter, dataSource: DataSource): string {
    const name = findField(dataSource, filter.field)?.name ?? filter.field;
    if (filter.aggregation) return `${aggregationLabels[filter.aggregation].short}(${name})`;
    const date = filter.date;
    if (date?.mode === 'part') return `${date.part.toUpperCase()}(${name})`;
    if (date?.mode === 'trunc') return `${date.level.toUpperCase()}(${name})`;
    return name;
}

// What a range slider moves over. Dates move by whole days.
export type RangeType = 'number' | 'date' | 'datetime';

// The kind of slider a field's range needs. An aggregate is a number, except MIN, MAX and
// friends of a date, which stay dates.
export function rangeType(
    dataType: DataType | undefined,
    aggregation: Aggregation | undefined,
): RangeType {
    const keepsType = !aggregation || ['min', 'max', 'attr', 'median'].includes(aggregation);
    if (keepsType && (dataType === 'date' || dataType === 'datetime')) return dataType;
    return 'number';
}

// The range a relative date keeps, for the preview under the control: "2026-09-01 to
// 2026-11-30". The end shown is the last day kept, not the exclusive bound.
export function relativePreview(
    condition: RelativeDateCondition,
    now: string,
    weekStart: 'sunday' | 'monday',
): string | undefined {
    const anchorText = typeof condition.anchor === 'string' ? condition.anchor : now;
    const anchor = parseIso(anchorText);
    if (!anchor) return undefined;
    const { start, end } = relativeDateRange(
        condition.unit,
        condition.mode,
        condition.n ?? 1,
        anchor,
        weekStart,
    );
    const subDay = ['hour', 'minute', 'second'].includes(condition.unit);
    const last = new Date(end.getTime() - (subDay ? 1000 : 86_400_000));
    const from = formatIso(start, subDay).replace('T', ' ');
    const to = formatIso(last, subDay).replace('T', ' ');
    return from === to ? from : `${from} to ${to}`;
}

// Today in the user's time zone, as the ISO date compile() takes for relative dates
export function today(now: Date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
