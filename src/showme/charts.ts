// The Show Me chart types: what each one needs and how it lays out the view.
// See docs/recon/vizql.md §6. The order of this list is the order of the Show Me panel.
import { MEASURE_NAMES, type Field } from '../spec/index.ts';
import {
    aggregateMeasures,
    analytics,
    drill,
    dualAxis,
    mark,
    ownCard,
    put,
    putAll,
    putColorAndDetail,
    putCrosstab,
    putMeasureValues,
    type Draft,
} from './layout.ts';
import type { Selection } from './selection.ts';

export type ChartId =
    | 'textTable'
    | 'heatMap'
    | 'highlightTable'
    | 'symbolMap'
    | 'filledMap'
    | 'pie'
    | 'horizontalBars'
    | 'stackedBars'
    | 'sideBySideBars'
    | 'treemap'
    | 'circleView'
    | 'sideBySideCircles'
    | 'continuousLines'
    | 'discreteLines'
    | 'dualLines'
    | 'continuousArea'
    | 'discreteArea'
    | 'dualCombination'
    | 'scatterPlot'
    | 'histogram'
    | 'boxAndWhisker'
    | 'gantt'
    | 'bulletGraph'
    | 'packedBubbles';

// [min, max], max may be Infinity
export type Range = [number, number];

export interface Requirements {
    // Date dimensions. Up to `max` of them are used as the date; any others count as
    // ordinary dimensions.
    dates?: Range;
    // Geographic dimensions, used the same way
    geo?: Range;
    // The other dimensions
    dimensions: Range;
    measures: Range;
}

// The selected fields split up the way one chart uses them
export interface Picked {
    dates: Field[];
    geos: Field[];
    // Dimensions not used as the date or the place
    dimensions: Field[];
    measures: Field[];
    fields: Field[];
}

export interface ChartDefinition {
    id: ChartId;
    label: string;
    requires: Requirements;
    // How good a default the chart is when no "best pick" rule names one. Higher is better.
    preference: number;
    // A need the field counts can't express (latitude/longitude, a bin field). Returns what
    // is missing, or undefined when the chart can be built.
    needs?: (picked: Picked) => string | undefined;
    // Lay out the cleared view
    build: (draft: Draft, picked: Picked) => void;
}

const any: Range = [0, Infinity];
const oneOrMore: Range = [1, Infinity];

// Split the selection for one chart's requirements
export function pick(requires: Requirements, selection: Selection, fields: Field[]): Picked {
    const dates = selection.dates.slice(0, requires.dates?.[1] ?? 0);
    const geos = selection.geos.slice(0, requires.geo?.[1] ?? 0);
    const used = [...dates, ...geos];
    return {
        dates,
        geos,
        dimensions: selection.dimensions.filter((field) => !used.includes(field)),
        measures: selection.measures,
        fields,
    };
}

function latitudeOf(fields: Field[]) {
    return fields.find((field) => field.geoRole === 'latitude');
}

function longitudeOf(fields: Field[]) {
    return fields.find((field) => field.geoRole === 'longitude');
}

function needsLatLong(picked: Picked) {
    if (latitudeOf(picked.fields) && longitudeOf(picked.fields)) return undefined;
    return 'needs latitude and longitude fields in the data source';
}

// The bin field made from the one selected measure
function binOf(picked: Picked) {
    const measure = picked.measures[0];
    return picked.fields.find((field) => field.source === 'bin' && field.of === measure?.id);
}

// Longitude on Columns and latitude on Rows
function putLatLong(draft: Draft) {
    const longitude = longitudeOf(draft.fields);
    const latitude = latitudeOf(draft.fields);
    if (longitude) put(draft, longitude.id, { shelf: 'columns' });
    if (latitude) put(draft, latitude.id, { shelf: 'rows' });
}

// The date as a continuous axis on Columns
function putContinuousDate(draft: Draft, date: Field, level: 'month' | 'day' = 'month') {
    return put(draft, date.id, { shelf: 'columns' }, { date: { mode: 'trunc', level } });
}

// The date as YEAR and QUARTER headers on Columns
function putDiscreteDate(draft: Draft, date: Field) {
    const year = put(
        draft,
        date.id,
        { shelf: 'columns' },
        { date: { mode: 'part', part: 'year' } },
    );
    drill(draft, year);
}

function buildLines(draft: Draft, picked: Picked, continuous: boolean) {
    if (continuous) putContinuousDate(draft, picked.dates[0]);
    else putDiscreteDate(draft, picked.dates[0]);
    putAll(draft, picked.measures, { shelf: 'rows' });
    putColorAndDetail(draft, picked.dimensions);
}

// Two measures on Rows sharing one pane
function buildDual(draft: Draft, picked: Picked) {
    putContinuousDate(draft, picked.dates[0]);
    const [first, second] = picked.measures;
    put(draft, first.id, { shelf: 'rows' });
    const secondPill = put(draft, second.id, { shelf: 'rows' });
    dualAxis(draft, secondPill);
    putColorAndDetail(draft, picked.dimensions);
    return secondPill;
}

export const charts: ChartDefinition[] = [
    {
        // Dimensions as headers, measures as numbers. Without a measure the cells show "Abc".
        id: 'textTable',
        label: 'Text table',
        requires: { dimensions: oneOrMore, measures: any },
        preference: 40,
        build(draft, { dimensions, measures }) {
            putCrosstab(draft, dimensions);
            if (measures.length === 1) {
                put(draft, measures[0].id, { shelf: 'marks', encoding: 'label' });
            } else if (measures.length > 1) {
                putMeasureValues(
                    draft,
                    measures,
                    { shelf: 'columns' },
                    { shelf: 'marks', encoding: 'label' },
                );
            }
            mark(draft, 'text');
        },
    },
    {
        id: 'heatMap',
        label: 'Heat map',
        requires: { dimensions: oneOrMore, measures: [1, 2] },
        preference: 25,
        build(draft, { dimensions, measures }) {
            putCrosstab(draft, dimensions);
            put(draft, measures[0].id, { shelf: 'marks', encoding: 'color' });
            if (measures[1]) put(draft, measures[1].id, { shelf: 'marks', encoding: 'size' });
            mark(draft, 'square');
        },
    },
    {
        id: 'highlightTable',
        label: 'Highlight table',
        requires: { dimensions: oneOrMore, measures: [1, 1] },
        preference: 28,
        build(draft, { dimensions, measures }) {
            putCrosstab(draft, dimensions);
            put(draft, measures[0].id, { shelf: 'marks', encoding: 'color' });
            put(draft, measures[0].id, { shelf: 'marks', encoding: 'label' });
            mark(draft, 'square');
        },
    },
    {
        id: 'symbolMap',
        label: 'Symbol map',
        requires: { geo: oneOrMore, dimensions: any, measures: [0, 2] },
        preference: 40,
        needs: needsLatLong,
        build(draft, { geos, dimensions, measures }) {
            putLatLong(draft);
            putAll(draft, [...geos, ...dimensions], { shelf: 'marks', encoding: 'detail' });
            if (measures[0]) put(draft, measures[0].id, { shelf: 'marks', encoding: 'size' });
            if (measures[1]) put(draft, measures[1].id, { shelf: 'marks', encoding: 'color' });
            mark(draft, 'circle');
        },
    },
    {
        id: 'filledMap',
        label: 'Filled map',
        requires: { geo: [1, 1], dimensions: any, measures: [0, 1] },
        preference: 30,
        needs: needsLatLong,
        build(draft, { geos, dimensions, measures }) {
            putLatLong(draft);
            putAll(draft, [...geos, ...dimensions], { shelf: 'marks', encoding: 'detail' });
            if (measures[0]) put(draft, measures[0].id, { shelf: 'marks', encoding: 'color' });
            mark(draft, 'map');
        },
    },
    {
        id: 'pie',
        label: 'Pie chart',
        requires: { dimensions: oneOrMore, measures: [1, 2] },
        preference: 14,
        build(draft, { dimensions, measures }) {
            putColorAndDetail(draft, dimensions);
            put(draft, measures[0].id, { shelf: 'marks', encoding: 'angle' });
            if (measures[1]) put(draft, measures[1].id, { shelf: 'marks', encoding: 'size' });
            mark(draft, 'pie');
        },
    },
    {
        id: 'horizontalBars',
        label: 'Horizontal bars',
        requires: { dimensions: any, measures: oneOrMore },
        preference: 50,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions, { shelf: 'rows' });
            putAll(draft, measures, { shelf: 'columns' });
            mark(draft, 'bar');
        },
    },
    {
        // The last dimension splits each bar by color
        id: 'stackedBars',
        label: 'Stacked bars',
        requires: { dimensions: oneOrMore, measures: oneOrMore },
        preference: 30,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions.slice(0, -1), { shelf: 'rows' });
            putAll(draft, dimensions.slice(-1), { shelf: 'marks', encoding: 'color' });
            putAll(draft, measures, { shelf: 'columns' });
            mark(draft, 'bar');
        },
    },
    {
        // Vertical bars, the last dimension (or the measure names) both on Columns and Color
        id: 'sideBySideBars',
        label: 'Side-by-side bars',
        requires: { dimensions: oneOrMore, measures: oneOrMore },
        preference: 35,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions, { shelf: 'columns' });
            if (measures.length === 1) {
                put(draft, measures[0].id, { shelf: 'rows' });
                put(draft, dimensions[dimensions.length - 1].id, {
                    shelf: 'marks',
                    encoding: 'color',
                });
            } else {
                putMeasureValues(draft, measures, { shelf: 'columns' }, { shelf: 'rows' });
                put(draft, MEASURE_NAMES, { shelf: 'marks', encoding: 'color' });
            }
            mark(draft, 'bar');
        },
    },
    {
        id: 'treemap',
        label: 'Treemap',
        requires: { dimensions: oneOrMore, measures: [1, 2] },
        preference: 15,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions, { shelf: 'marks', encoding: 'label' });
            put(draft, measures[0].id, { shelf: 'marks', encoding: 'size' });
            const colorBy = measures[1] ?? measures[0];
            put(draft, colorBy.id, { shelf: 'marks', encoding: 'color' });
            mark(draft, 'square');
        },
    },
    {
        id: 'circleView',
        label: 'Circle view',
        requires: { dimensions: oneOrMore, measures: oneOrMore },
        preference: 18,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions.slice(0, 1), { shelf: 'rows' });
            putColorAndDetail(draft, dimensions.slice(1));
            putAll(draft, measures, { shelf: 'columns' });
            mark(draft, 'circle');
        },
    },
    {
        id: 'sideBySideCircles',
        label: 'Side-by-side circles',
        requires: { dimensions: oneOrMore, measures: oneOrMore },
        preference: 16,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions, { shelf: 'rows' });
            put(draft, dimensions[dimensions.length - 1].id, { shelf: 'marks', encoding: 'color' });
            putAll(draft, measures, { shelf: 'columns' });
            mark(draft, 'circle');
        },
    },
    {
        // Monthly instead of yearly: a few yearly points barely make a line
        id: 'continuousLines',
        label: 'Lines (continuous)',
        requires: { dates: [1, 1], dimensions: any, measures: oneOrMore },
        preference: 45,
        build(draft, picked) {
            buildLines(draft, picked, true);
            mark(draft, 'line');
        },
    },
    {
        id: 'discreteLines',
        label: 'Lines (discrete)',
        requires: { dates: [1, 1], dimensions: any, measures: oneOrMore },
        preference: 30,
        build(draft, picked) {
            buildLines(draft, picked, false);
            mark(draft, 'line');
        },
    },
    {
        id: 'dualLines',
        label: 'Dual lines',
        requires: { dates: [1, 1], dimensions: any, measures: [2, 2] },
        preference: 20,
        build(draft, picked) {
            buildDual(draft, picked);
            mark(draft, 'line');
        },
    },
    {
        id: 'continuousArea',
        label: 'Area (continuous)',
        requires: { dates: [1, 1], dimensions: any, measures: oneOrMore },
        preference: 22,
        build(draft, picked) {
            buildLines(draft, picked, true);
            mark(draft, 'area');
        },
    },
    {
        id: 'discreteArea',
        label: 'Area (discrete)',
        requires: { dates: [1, 1], dimensions: any, measures: oneOrMore },
        preference: 20,
        build(draft, picked) {
            buildLines(draft, picked, false);
            mark(draft, 'area');
        },
    },
    {
        // Bars for the first measure, a line for the second, on a dual axis
        id: 'dualCombination',
        label: 'Dual combination',
        requires: { dates: [1, 1], dimensions: any, measures: [2, 2] },
        preference: 20,
        build(draft, picked) {
            const secondPill = buildDual(draft, picked);
            mark(draft, 'bar');
            ownCard(draft, secondPill, 'line');
        },
    },
    {
        // Extra measures go on Color and Size, dimensions split the marks
        id: 'scatterPlot',
        label: 'Scatter plot',
        requires: { dimensions: any, measures: [2, 4] },
        preference: 40,
        build(draft, { dimensions, measures }) {
            const [x, y, color, size] = measures;
            put(draft, x.id, { shelf: 'columns' });
            put(draft, y.id, { shelf: 'rows' });
            putAll(draft, dimensions, { shelf: 'marks', encoding: 'detail' });
            if (color) put(draft, color.id, { shelf: 'marks', encoding: 'color' });
            if (size) put(draft, size.id, { shelf: 'marks', encoding: 'size' });
            mark(draft, 'circle');
        },
    },
    {
        // Bins of the measure on Columns, the count per bin on Rows. Uses a bin field the
        // data source already has, because a sheet change can't add fields.
        id: 'histogram',
        label: 'Histogram',
        requires: { dimensions: [0, 0], measures: [1, 1] },
        preference: 25,
        needs(picked) {
            if (picked.measures.length !== 1 || binOf(picked)) return undefined;
            return `needs bins of ${picked.measures[0].name} (create bins first)`;
        },
        build(draft, picked) {
            const bin = binOf(picked);
            if (bin) put(draft, bin.id, { shelf: 'columns' }, { kind: 'discrete' });
            put(draft, picked.measures[0].id, { shelf: 'rows' }, { aggregation: 'count' });
            mark(draft, 'bar');
        },
    },
    {
        // One circle per member with a box plot drawn over them. With one dimension the
        // members only split the marks (one box); without one each row is a mark.
        id: 'boxAndWhisker',
        label: 'Box-and-whisker plot',
        requires: { dimensions: any, measures: oneOrMore },
        preference: 18,
        build(draft, { dimensions, measures }) {
            if (dimensions.length > 1) {
                putAll(draft, dimensions.slice(0, 1), { shelf: 'columns' });
                putAll(draft, dimensions.slice(1), { shelf: 'marks', encoding: 'detail' });
            } else {
                putAll(draft, dimensions, { shelf: 'marks', encoding: 'detail' });
            }
            if (dimensions.length === 0) aggregateMeasures(draft, false);
            const pills = putAll(draft, measures, { shelf: 'rows' });
            for (const pillId of pills) {
                analytics(draft, {
                    kind: 'boxPlot',
                    scope: 'pane',
                    axisPillId: pillId,
                    whiskers: 'iqr',
                    hideUnderlyingMarks: false,
                });
            }
            mark(draft, 'circle');
        },
    },
    {
        // A bar from each date, one row per member; the first measure sets the length
        id: 'gantt',
        label: 'Gantt chart',
        requires: { dates: [1, 1], dimensions: oneOrMore, measures: [0, 2] },
        preference: 15,
        build(draft, { dates, dimensions, measures }) {
            putContinuousDate(draft, dates[0], 'day');
            putAll(draft, dimensions, { shelf: 'rows' });
            if (measures[0]) put(draft, measures[0].id, { shelf: 'marks', encoding: 'size' });
            if (measures[1]) put(draft, measures[1].id, { shelf: 'marks', encoding: 'color' });
            mark(draft, 'gantt');
        },
    },
    {
        // A bar for the first measure, the second as a target line in each cell with bands
        // at 60% and 80% of it
        id: 'bulletGraph',
        label: 'Bullet graph',
        requires: { dimensions: any, measures: [2, 2] },
        preference: 18,
        build(draft, { dimensions, measures }) {
            const [actual, target] = measures;
            putAll(draft, dimensions, { shelf: 'rows' });
            const axis = put(draft, actual.id, { shelf: 'columns' });
            put(draft, target.id, { shelf: 'marks', encoding: 'detail' });
            const targetValue = {
                source: 'measure',
                field: target.id,
                aggregation: target.defaultAggregation,
                computation: 'avg',
            } as const;
            analytics(draft, {
                kind: 'distributionBand',
                scope: 'cell',
                axisPillId: axis,
                distribution: { type: 'percentages', values: [60, 80], of: targetValue },
                symmetric: false,
                label: { mode: 'none' },
            });
            analytics(draft, {
                kind: 'referenceLine',
                scope: 'cell',
                axisPillId: axis,
                value: targetValue,
                label: { mode: 'none' },
            });
            mark(draft, 'bar');
        },
    },
    {
        id: 'packedBubbles',
        label: 'Packed bubbles',
        requires: { dimensions: oneOrMore, measures: [1, 2] },
        preference: 12,
        build(draft, { dimensions, measures }) {
            putAll(draft, dimensions, { shelf: 'marks', encoding: 'label' });
            put(draft, measures[0].id, { shelf: 'marks', encoding: 'size' });
            const colorBy = measures[1] ?? dimensions[0];
            put(draft, colorBy.id, { shelf: 'marks', encoding: 'color' });
            mark(draft, 'circle');
        },
    },
];
