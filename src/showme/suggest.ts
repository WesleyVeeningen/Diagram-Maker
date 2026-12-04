// Show Me: from the fields in play to a ranked list of chart types, each with the change
// that builds it. A pure function: nothing is changed until the caller runs `apply`.
import { SpecError, type Field, type FieldId, type Sheet } from '../spec/index.ts';
import { charts, pick, type ChartDefinition, type ChartId, type Range } from './charts.ts';
import { clearView, draftSheet, startDraft } from './layout.ts';
import { classify, collectFields, type Selection } from './selection.ts';

export interface Suggestion {
    chart: ChartId;
    label: string;
    enabled: boolean;
    // Higher is better. The best pick gets BEST_BONUS on top of its preference.
    score: number;
    // What the chart needs, like "needs 1 date, 0+ dimensions, 1+ measures". When the
    // chart is disabled for another reason that reason is added after a semicolon.
    reason: string;
    // Rebuild the sheet as this chart. Throws when the chart is disabled.
    apply(sheet: Sheet): Sheet;
}

export const BEST_BONUS = 100;

// The "best pick" rules (docs/recon/vizql.md §6), first match whose chart is enabled wins.
// `dimensions` here are the plain ones: dates and places have their own rules above them.
interface Counts {
    dimensions: number;
    dates: number;
    geos: number;
    measures: number;
}

const bestRules: { when: (counts: Counts) => boolean; chart: ChartId }[] = [
    { when: (c) => c.geos >= 1, chart: 'symbolMap' },
    { when: (c) => c.dates >= 1 && c.measures >= 1, chart: 'continuousLines' },
    { when: (c) => c.dimensions === 0 && c.measures >= 2 && c.measures <= 4, chart: 'scatterPlot' },
    { when: (c) => c.dimensions >= 2 && c.measures >= 1, chart: 'textTable' },
    { when: (c) => c.dimensions <= 1 && c.measures >= 1, chart: 'horizontalBars' },
    { when: (c) => c.dimensions >= 1 && c.measures === 0, chart: 'textTable' },
];

// Ranked: enabled charts by score (best first), then the disabled ones in panel order.
// `selected` are the fields picked in the data pane; the fields already in the view count
// too. `fields` are the fields of the sheet's data source.
export function suggest(selected: FieldId[], sheet: Sheet, fields: Field[]): Suggestion[] {
    const selection = classify(collectFields(selected, sheet, fields));
    const suggestions = charts.map((chart) => evaluate(chart, selection, fields));

    const best = bestChart(selection, suggestions);
    for (const suggestion of suggestions) {
        if (suggestion.chart === best) suggestion.score += BEST_BONUS;
    }

    const enabled = suggestions.filter((s) => s.enabled).sort((a, b) => b.score - a.score);
    const disabled = suggestions.filter((s) => !s.enabled);
    return [...enabled, ...disabled];
}

function evaluate(chart: ChartDefinition, selection: Selection, fields: Field[]): Suggestion {
    const picked = pick(chart.requires, selection, fields);
    const { requires } = chart;

    const countsFit =
        selection.dates.length >= (requires.dates?.[0] ?? 0) &&
        selection.geos.length >= (requires.geo?.[0] ?? 0) &&
        inRange(picked.dimensions.length, requires.dimensions) &&
        inRange(picked.measures.length, requires.measures);
    const missing = countsFit ? chart.needs?.(picked) : undefined;
    const enabled = countsFit && missing === undefined;

    let reason = describe(chart);
    if (missing) reason += `; ${missing}`;

    return {
        chart: chart.id,
        label: chart.label,
        enabled,
        score: enabled ? chart.preference : 0,
        reason,
        apply(sheet: Sheet): Sheet {
            if (!enabled) throw new SpecError(`${chart.label} is not available: ${reason}`);
            const draft = startDraft(sheet, fields);
            clearView(draft);
            chart.build(draft, picked);
            return draftSheet(draft);
        },
    };
}

function bestChart(selection: Selection, suggestions: Suggestion[]): ChartId | undefined {
    const counts: Counts = {
        dimensions: selection.dimensions.length - selection.dates.length - selection.geos.length,
        dates: selection.dates.length,
        geos: selection.geos.length,
        measures: selection.measures.length,
    };
    const isEnabled = (id: ChartId) => suggestions.some((s) => s.chart === id && s.enabled);
    return bestRules.find((rule) => rule.when(counts) && isEnabled(rule.chart))?.chart;
}

function inRange(count: number, [min, max]: Range): boolean {
    return count >= min && count <= max;
}

// The hover text: "needs 1 date, 0+ dimensions, 1+ measures"
export function describe(chart: ChartDefinition): string {
    const { requires } = chart;
    const parts: string[] = [];
    if (requires.dates) parts.push(countText(requires.dates, 'date', 'dates'));
    if (requires.geo) parts.push(countText(requires.geo, 'geographic field', 'geographic fields'));
    parts.push(countText(requires.dimensions, 'dimension', 'dimensions'));
    parts.push(countText(requires.measures, 'measure', 'measures'));
    return `needs ${parts.join(', ')}`;
}

function countText([min, max]: Range, one: string, many: string): string {
    if (max === Infinity) return `${min}+ ${many}`;
    if (min === max) return `${min} ${min === 1 ? one : many}`;
    return `${min}–${max} ${many}`;
}
