import type { FieldId, Sheet } from '../spec/index.ts';
import { expectValid } from '../spec/testing.ts';
import { autoMarkType } from './autoMark.ts';
import { chartCases } from './cases.ts';
import type { ChartId } from './charts.ts';
import { blankSheet, fields, workbookWith } from './fixtures.ts';
import { suggest } from './suggest.ts';

function applyChart(chart: ChartId, selected: FieldId[], sheet: Sheet = blankSheet()): Sheet {
    const suggestion = suggest(selected, sheet, fields).find((s) => s.chart === chart);
    if (!suggestion?.enabled) throw new Error(`${chart} is not enabled for [${selected}]`);
    return suggestion.apply(sheet);
}

// A sheet with a bit of everything: a dual axis with its own card, a measure on Color, an
// analytics item, Pages, a filter and Measure Values
function busySheet(): Sheet {
    return blankSheet({
        columns: [{ id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'month' } }],
        rows: [
            { id: 'p2', field: 'sales', aggregation: 'sum' },
            { id: 'p3', field: 'profit', aggregation: 'sum', dualAxis: { synchronized: true } },
        ],
        pages: [{ id: 'p4', field: 'segment' }],
        measureValues: [{ id: 'p5', field: 'quantity', aggregation: 'sum' }],
        filters: [
            {
                id: 'f1',
                field: 'region',
                stage: 'dimension',
                condition: { kind: 'list', values: ['West'], exclude: false },
            },
        ],
        layers: [
            {
                id: 'l1',
                markType: 'line',
                encodings: {
                    color: { id: 'p6', field: 'discount', aggregation: 'avg' },
                    label: [],
                    detail: [],
                    tooltip: [],
                },
            },
            {
                id: 'l2',
                pillId: 'p3',
                markType: 'bar',
                encodings: { label: [], detail: [{ id: 'p7', field: 'city' }], tooltip: [] },
            },
        ],
        analytics: [
            {
                kind: 'referenceLine',
                id: 'a1',
                scope: 'table',
                axisPillId: 'p2',
                value: { source: 'constant', value: 100 },
                label: { mode: 'value' },
            },
        ],
    });
}

describe('apply: every result passes validate()', () => {
    it('the busy sheet is valid to start with', () => {
        expectValid(workbookWith(busySheet()));
    });

    for (const { chart, enabledWith, rich } of chartCases) {
        it(`${chart}`, () => {
            expectValid(workbookWith(applyChart(chart, enabledWith)));
            expectValid(workbookWith(applyChart(chart, rich)));
        });
    }

    for (const { chart, rich } of chartCases) {
        it(`${chart} over a busy sheet`, () => {
            // Picked on a blank sheet, applied to the busy one: everything old must go cleanly
            const suggestion = suggest(rich, blankSheet(), fields).find((s) => s.chart === chart);
            expect(suggestion?.enabled).toBe(true);
            expectValid(workbookWith(suggestion!.apply(busySheet())));
        });
    }
});

describe('apply: layouts', () => {
    it('keeps Pages, filters and the sheet id; clears everything else first', () => {
        const result = applyChart('horizontalBars', ['region'], busySheet());
        expect(result.id).toBe('sheet1');
        expect(result.pages).toEqual(busySheet().pages);
        expect(result.filters).toEqual(busySheet().filters);
        expect(result.analytics).toEqual([]);
        expect(result.measureValues).toEqual([]);
        expect(result.layers).toHaveLength(1);
    });

    it('horizontal bars: dimensions on Rows, measures on Columns, Automatic mark', () => {
        const sheet = applyChart('horizontalBars', ['region', 'sales']);
        expect(sheet.rows.map((p) => p.field)).toEqual(['region']);
        expect(sheet.columns.map((p) => p.field)).toEqual(['sales']);
        expect(sheet.layers[0].markType).toBe('auto');
        expect(autoMarkType(sheet, fields)).toBe('bar');
    });

    it('text table: two measures become Measure Names and Measure Values', () => {
        const sheet = applyChart('textTable', ['region', 'category', 'sales', 'profit']);
        expect(sheet.rows.map((p) => p.field)).toEqual(['region']);
        expect(sheet.columns.map((p) => p.field)).toEqual(['category', '$measure_names']);
        expect(sheet.layers[0].encodings.label.map((p) => p.field)).toEqual(['$measure_values']);
        expect(sheet.measureValues.map((p) => p.field)).toEqual(['sales', 'profit']);
    });

    it('circle view sets the mark itself, because Automatic would draw bars', () => {
        const sheet = applyChart('circleView', ['region', 'sales']);
        expect(sheet.layers[0].markType).toBe('circle');
    });

    it('continuous lines: a monthly date axis, other dimensions on Color', () => {
        const sheet = applyChart('continuousLines', ['order_date', 'region', 'sales']);
        expect(sheet.columns).toEqual([
            { id: 'p1', field: 'order_date', date: { mode: 'trunc', level: 'month' } },
        ]);
        expect(sheet.layers[0].encodings.color?.field).toBe('region');
        expect(autoMarkType(sheet, fields)).toBe('line');
    });

    it('discrete lines: YEAR then QUARTER headers', () => {
        const sheet = applyChart('discreteLines', ['order_date', 'sales']);
        expect(sheet.columns.map((p) => p.date)).toEqual([
            { mode: 'part', part: 'year' },
            { mode: 'part', part: 'quarter' },
        ]);
    });

    it('dual combination: bars and a line on a dual axis', () => {
        const sheet = applyChart('dualCombination', ['order_date', 'sales', 'profit']);
        expect(sheet.rows[1].dualAxis).toBeDefined();
        expect(sheet.layers.map((l) => [l.pillId, l.markType])).toEqual([
            [undefined, 'bar'],
            [sheet.rows[1].id, 'line'],
        ]);
    });

    it('histogram: the bin field on Columns, a count on Rows', () => {
        const sheet = applyChart('histogram', ['sales']);
        expect(sheet.columns.map((p) => p.field)).toEqual(['sales_bin']);
        expect(sheet.rows[0]).toMatchObject({ field: 'sales', aggregation: 'count' });
    });

    it('box plot: one box per measure axis; without a dimension each row is a mark', () => {
        const sheet = applyChart('boxAndWhisker', ['sales', 'profit']);
        expect(sheet.analytics.map((a) => [a.kind, 'axisPillId' in a && a.axisPillId])).toEqual(
            sheet.rows.map((p) => ['boxPlot', p.id]),
        );
        expect(sheet.options.aggregateMeasures).toBe(false);
    });

    it('symbol map: longitude × latitude, places on Detail, circles', () => {
        const sheet = applyChart('symbolMap', ['state', 'sales']);
        expect(sheet.columns.map((p) => p.field)).toEqual(['longitude']);
        expect(sheet.rows.map((p) => p.field)).toEqual(['latitude']);
        expect(sheet.layers[0].encodings.detail.map((p) => p.field)).toEqual(['state']);
        expect(sheet.layers[0].encodings.size?.field).toBe('sales');
        // Automatic would fill the states, so the circle is set explicitly
        expect(sheet.layers[0].markType).toBe('circle');
    });

    it('filled map: Automatic already fills a state', () => {
        const sheet = applyChart('filledMap', ['state', 'sales']);
        expect(sheet.layers[0].markType).toBe('auto');
        expect(autoMarkType(sheet, fields)).toBe('map');
    });

    it('bullet graph: a target line and bands from the second measure', () => {
        const sheet = applyChart('bulletGraph', ['region', 'sales', 'profit']);
        expect(sheet.analytics.map((a) => a.kind)).toEqual(['distributionBand', 'referenceLine']);
        expect(sheet.layers[0].encodings.detail.map((p) => p.field)).toEqual(['profit']);
    });

    it("doesn't change the sheet it was given", () => {
        const sheet = busySheet();
        const before = JSON.stringify(sheet);
        applyChart('horizontalBars', ['region'], sheet);
        expect(JSON.stringify(sheet)).toBe(before);
    });
});
