// What the Marks card shows: its tabs, the mark each card draws and the encodings it offers.
// Pure functions of the spec, so the card, the drag rules and the tests agree.
import type { ResolvedMarkType } from '../../compiler/index.ts';
import { autoMarkType } from '../../showme/index.ts';
import {
    resolvePill,
    type DataSource,
    type EncodingName,
    type MarksLayer,
    type MarkType,
    type Pill,
    type Sheet,
} from '../../spec/index.ts';
import { encodingsFor } from '../dnd/rules.ts';
import { pillText, pillTitle } from '../labels.ts';
import type { CardTab } from './cardState.ts';

export const markTypeNames: Record<MarkType, string> = {
    auto: 'Automatic',
    bar: 'Bar',
    line: 'Line',
    area: 'Area',
    square: 'Square',
    circle: 'Circle',
    shape: 'Shape',
    text: 'Text',
    map: 'Map',
    pie: 'Pie',
    gantt: 'Gantt bar',
    polygon: 'Polygon',
};

// The order of the picker
export const markTypes = Object.keys(markTypeNames) as MarkType[];

export interface CardInfo {
    tab: CardTab;
    // "All" or the measure, like "SUM(Sales)"
    title: string;
    // The measure's own card. Undefined on a measure tab that still uses the first card.
    layer?: MarksLayer;
}

// The measures on one shelf that draw an axis
function axisMeasures(pills: Pill[], dataSource: DataSource): Pill[] {
    return pills.filter((pill) => resolvePill(pill, dataSource)?.kind === 'continuous');
}

// After "All", one tab per measure on a shelf that holds two or more of them (stacked
// axes or a dual axis). One measure per shelf, like a scatter plot, has a single card.
export function cardTabs(sheet: Sheet, dataSource: DataSource): CardInfo[] {
    const all: CardInfo = { tab: 'all', title: 'All', layer: sheet.layers[0] };
    const measures = [sheet.rows, sheet.columns]
        .map((pills) => axisMeasures(pills, dataSource))
        .filter((list) => list.length >= 2)
        .flat();
    if (measures.length === 0) return [all];
    return [
        all,
        ...measures.map((pill) => ({
            tab: pill.id,
            title: pillTitle(pillText(pill, dataSource)),
            layer: sheet.layers.find((layer) => layer.pillId === pill.id),
        })),
    ];
}

// The tab to show: the stored one while it still exists, else All
export function currentCard(cards: CardInfo[], tab: CardTab): CardInfo {
    return cards.find((card) => card.tab === tab) ?? cards[0];
}

// What a card draws. Automatic asks Show Me's rule, the same one the compiler uses.
export function resolvedMarkType(
    sheet: Sheet,
    dataSource: DataSource,
    layer: MarksLayer,
): ResolvedMarkType {
    return layer.markType === 'auto'
        ? autoMarkType(sheet, dataSource.fields, layer.id)
        : layer.markType;
}

// The drop targets on a card follow the mark it draws: Shape for shapes, Path for lines
// and polygons, Angle for pies
export function visibleEncodings(
    sheet: Sheet,
    dataSource: DataSource,
    layer: MarksLayer,
): EncodingName[] {
    return encodingsFor(resolvedMarkType(sheet, dataSource, layer));
}

// Every pill on a card, in the order of its drop targets
export function encodedPills(layer: MarksLayer): { encoding: EncodingName; pill: Pill }[] {
    const { encodings } = layer;
    const list: { encoding: EncodingName; pill: Pill }[] = [];
    for (const encoding of ['color', 'size', 'shape', 'path', 'angle'] as const) {
        const pill = encodings[encoding];
        if (pill) list.push({ encoding, pill });
    }
    for (const encoding of ['label', 'detail', 'tooltip'] as const) {
        for (const pill of encodings[encoding]) list.push({ encoding, pill });
    }
    return list;
}
