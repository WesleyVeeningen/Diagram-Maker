// How fields and pills are named on screen: "SUM(Sales)", "YEAR(Order Date)", "Rows".
import {
    findField,
    isDateType,
    MEASURE_NAMES,
    MEASURE_VALUES,
    resolvePill,
    type Aggregation,
    type DataSource,
    type DateOption,
    type EncodingName,
    type Field,
    type Kind,
    type Pill,
} from '../spec/index.ts';

export const aggregationLabels: Record<Aggregation, { short: string; name: string }> = {
    sum: { short: 'SUM', name: 'Sum' },
    avg: { short: 'AVG', name: 'Average' },
    median: { short: 'MEDIAN', name: 'Median' },
    count: { short: 'CNT', name: 'Count' },
    countd: { short: 'CNTD', name: 'Count (distinct)' },
    min: { short: 'MIN', name: 'Minimum' },
    max: { short: 'MAX', name: 'Maximum' },
    attr: { short: 'ATTR', name: 'Attribute' },
    stdev: { short: 'STDEV', name: 'Std. deviation' },
    stdevp: { short: 'STDEVP', name: 'Std. deviation (pop.)' },
    var: { short: 'VAR', name: 'Variance' },
    varp: { short: 'VARP', name: 'Variance (pop.)' },
    agg: { short: 'AGG', name: 'Aggregate' },
};

export const encodingLabels: Record<EncodingName, string> = {
    color: 'Color',
    size: 'Size',
    shape: 'Shape',
    path: 'Path',
    angle: 'Angle',
    label: 'Label',
    detail: 'Detail',
    tooltip: 'Tooltip',
};

function dateLabel(date: DateOption): string | undefined {
    if (date.mode === 'part') return date.part.toUpperCase();
    if (date.mode === 'trunc') return date.level.toUpperCase();
    return undefined;
}

// The parts of a pill label: an optional prefix in front of "(Field)"
export interface PillText {
    prefix?: string;
    name: string;
    kind: Kind;
    // The field behind it, for the type icon
    field?: Field;
    // A quick or edited table calc runs on it: the pill shows a Δ
    tableCalc?: boolean;
}

export function pillText(pill: Pill, dataSource: DataSource): PillText {
    if (pill.field === MEASURE_NAMES) return { name: 'Measure Names', kind: 'discrete' };
    if (pill.field === MEASURE_VALUES) return { name: 'Measure Values', kind: 'continuous' };

    const resolved = resolvePill(pill, dataSource);
    const field = findField(dataSource, pill.field);
    if (!resolved || !field) return { name: pill.field, kind: 'discrete' };

    if (resolved.role === 'measure' && resolved.aggregation) {
        return {
            prefix: aggregationLabels[resolved.aggregation].short,
            name: field.name,
            kind: resolved.kind,
            field,
            tableCalc: pill.tableCalc ? true : undefined,
        };
    }
    const prefix = pill.date ? dateLabel(pill.date) : undefined;
    return { prefix, name: field.name, kind: resolved.kind, field };
}

// "SUM(Sales)" as plain text, for labels, menus and announcements
export function pillTitle(text: PillText): string {
    return text.prefix ? `${text.prefix}(${text.name})` : text.name;
}

// The pill a field gets when it is dropped, without an id yet. Mirrors addFieldToShelf:
// measures take their default aggregation, dates come in as the YEAR part.
export function previewPill(field: Field): Pill {
    const pill: Pill = { id: '', field: field.id };
    if (field.role === 'measure') pill.aggregation = field.defaultAggregation;
    else if (isDateType(field.dataType)) pill.date = { mode: 'part', part: 'year' };
    return pill;
}

// The type icon for a field: text lines, calendar, map pin, ruler with trend, script f
export function fieldIcon(field: Field | undefined): 'text' | 'date' | 'geo' | 'number' | 'calc' {
    if (!field) return 'text';
    if (field.source === 'calc') return 'calc';
    if (field.geoRole) return 'geo';
    if (isDateType(field.dataType)) return 'date';
    if (field.dataType === 'integer' || field.dataType === 'float') return 'number';
    return 'text';
}
