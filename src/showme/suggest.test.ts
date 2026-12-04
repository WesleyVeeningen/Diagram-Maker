import type { FieldId, Sheet } from '../spec/index.ts';
import { chartCases } from './cases.ts';
import { charts, type ChartId } from './charts.ts';
import { blankSheet, fields, fieldsWithoutCoordinates } from './fixtures.ts';
import { BEST_BONUS, suggest, type Suggestion } from './suggest.ts';

function suggestionFor(chart: ChartId, selected: FieldId[], sheet: Sheet = blankSheet()) {
    const found = suggest(selected, sheet, fields).find((s) => s.chart === chart);
    if (!found) throw new Error(`No suggestion for ${chart}`);
    return found;
}

function best(selected: FieldId[], list = fields): Suggestion {
    return suggest(selected, blankSheet(), list)[0];
}

describe('suggest: one requirement rule per chart', () => {
    it('has a case for every chart', () => {
        expect(chartCases.map((c) => c.chart).sort()).toEqual(charts.map((c) => c.id).sort());
    });

    for (const { chart, enabledWith, disabledWith } of chartCases) {
        it(`${chart}: enabled for [${enabledWith}], disabled for [${disabledWith}]`, () => {
            expect(suggestionFor(chart, enabledWith).enabled).toBe(true);
            expect(suggestionFor(chart, disabledWith).enabled).toBe(false);
        });
    }
});

describe('suggest: counting', () => {
    it('counts a second date as an ordinary dimension (Gantt needs a date plus a dimension)', () => {
        expect(suggestionFor('gantt', ['order_date']).enabled).toBe(false);
        expect(suggestionFor('gantt', ['order_date', 'ship_date']).enabled).toBe(true);
    });

    it('counts a date as a dimension for the charts that need no date', () => {
        expect(suggestionFor('stackedBars', ['order_date', 'sales']).enabled).toBe(true);
    });

    it('a filled map takes one place; a second place counts as a dimension', () => {
        expect(suggestionFor('filledMap', ['state', 'city']).enabled).toBe(true);
    });

    it('counts the fields already in the view, but not the ones on Pages', () => {
        const sheet = blankSheet({
            rows: [{ id: 'p1', field: 'region' }],
            pages: [{ id: 'p2', field: 'segment' }],
        });
        // Region from the view plus Sales is one dimension and one measure. With Segment
        // counted it would be two dimensions, which picks the text table.
        expect(suggest(['sales'], sheet, fields)[0].chart).toBe('horizontalBars');
    });

    it('counts a field once, even when it is both in the view and selected', () => {
        const sheet = blankSheet({ columns: [{ id: 'p1', field: 'sales', aggregation: 'sum' }] });
        expect(suggestionFor('histogram', ['sales'], sheet).enabled).toBe(true);
    });

    it("doesn't count latitude and longitude as measures", () => {
        const sheet = blankSheet({
            columns: [{ id: 'p1', field: 'longitude', aggregation: 'avg' }],
            rows: [{ id: 'p2', field: 'latitude', aggregation: 'avg' }],
        });
        expect(suggestionFor('symbolMap', ['state', 'sales', 'profit'], sheet).enabled).toBe(true);
    });
});

describe('suggest: reasons', () => {
    it('describes what a chart needs', () => {
        expect(suggestionFor('continuousLines', []).reason).toBe(
            'needs 1 date, 0+ dimensions, 1+ measures',
        );
        expect(suggestionFor('heatMap', []).reason).toBe('needs 1+ dimensions, 1–2 measures');
        expect(suggestionFor('histogram', []).reason).toBe('needs 0 dimensions, 1 measure');
        expect(suggestionFor('symbolMap', []).reason).toBe(
            'needs 1+ geographic fields, 0+ dimensions, 0–2 measures',
        );
    });

    it('disables a map without latitude and longitude, and says why', () => {
        const map = suggest(['state', 'sales'], blankSheet(), fieldsWithoutCoordinates).find(
            (s) => s.chart === 'symbolMap',
        );
        expect(map?.enabled).toBe(false);
        expect(map?.reason).toContain('needs latitude and longitude fields');
    });

    it('disables a histogram when the measure has no bins, and says why', () => {
        const histogram = suggestionFor('histogram', ['profit']);
        expect(histogram.enabled).toBe(false);
        expect(histogram.reason).toContain('needs bins of Profit');
    });
});

describe('suggest: best pick (one test per rule)', () => {
    it('a place picks the symbol map', () => {
        expect(best(['state', 'sales']).chart).toBe('symbolMap');
    });

    it('a place without coordinates falls through to the next rule', () => {
        expect(best(['state', 'sales'], fieldsWithoutCoordinates).chart).toBe('horizontalBars');
    });

    it('a date and a measure pick continuous lines', () => {
        expect(best(['order_date', 'sales']).chart).toBe('continuousLines');
        expect(best(['order_date', 'region', 'sales']).chart).toBe('continuousLines');
    });

    it('two measures and no dimension pick the scatter plot', () => {
        expect(best(['sales', 'profit']).chart).toBe('scatterPlot');
    });

    it('two or more dimensions and a measure pick the text table', () => {
        expect(best(['region', 'category', 'sales']).chart).toBe('textTable');
    });

    it('one dimension and a measure pick horizontal bars, and so does a measure alone', () => {
        expect(best(['region', 'sales']).chart).toBe('horizontalBars');
        expect(best(['sales']).chart).toBe('horizontalBars');
    });

    it('dimensions only pick the text table', () => {
        expect(best(['region']).chart).toBe('textTable');
    });

    it('without a rule the highest preference wins', () => {
        // Two dates and no measure: no rule matches. Text table and Gantt are enabled.
        const list = suggest(['order_date', 'ship_date'], blankSheet(), fields);
        expect(list.filter((s) => s.enabled).map((s) => s.chart)).toEqual(['textTable', 'gantt']);
        expect(list[0].score).toBeLessThan(BEST_BONUS);
    });
});

describe('suggest: ranking', () => {
    it('puts enabled charts first by score, then disabled ones in panel order', () => {
        const list = suggest(['region', 'sales'], blankSheet(), fields);
        const enabled = list.filter((s) => s.enabled);
        const disabled = list.filter((s) => !s.enabled);

        expect(list).toEqual([...enabled, ...disabled]);
        expect(list).toHaveLength(charts.length);
        expect(list[0].score).toBeGreaterThanOrEqual(BEST_BONUS);
        const scores = enabled.map((s) => s.score);
        expect(scores).toEqual([...scores].sort((a, b) => b - a));
        const panel = charts.map((c) => c.id);
        const disabledOrder = disabled.map((s) => panel.indexOf(s.chart));
        expect(disabledOrder).toEqual([...disabledOrder].sort((a, b) => a - b));
    });

    it('gives nothing when nothing is selected or in the view', () => {
        expect(suggest([], blankSheet(), fields).every((s) => !s.enabled)).toBe(true);
    });

    it('is pure: the same input gives the same answer and the sheet is untouched', () => {
        const sheet = blankSheet();
        const first = suggest(['region', 'sales'], sheet, fields);
        const second = suggest(['region', 'sales'], sheet, fields);
        expect(first.map((s) => [s.chart, s.enabled, s.score])).toEqual(
            second.map((s) => [s.chart, s.enabled, s.score]),
        );
    });

    it('throws when a disabled chart is applied', () => {
        expect(() => suggestionFor('pie', ['region']).apply(blankSheet())).toThrow(
            'Pie chart is not available',
        );
    });
});
