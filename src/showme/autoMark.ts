// The "Automatic" mark type: which mark a Marks card draws when its type is 'auto'.
// See docs/recon/vizql.md §3 "How Automatic picks a mark". The compiler calls this too, so
// it is the one copy of the rule.
import {
    isDateType,
    resolvePill,
    sheetPills,
    type Field,
    type Id,
    type MarkType,
    type Pill,
    type ResolvedPill,
    type Sheet,
} from '../spec/index.ts';
import { isPolygonGeo, scratchDataSource } from './selection.ts';

export type ResolvedMarkType = Exclude<MarkType, 'auto'>;

// The rules, first match wins. x and y are the innermost pills of Columns and Rows.
// 1. longitude × latitude                  -> map (a place with polygons on the card) or circle
// 2. date dimension × continuous measure   -> line
// 3. continuous × continuous               -> circle
// 4. continuous on one axis                -> bar
// 5. no axis, a continuous measure on Color -> square (heat map)
// 6. anything else                          -> text
//
// Rule 2 takes discrete dates too (YEAR(Order Date) × SUM(Sales) draws a line, like the
// reference tool does), and it has to run before rule 3 because a continuous date is an axis.
export function autoMarkType(sheet: Sheet, fields: Field[], layerId?: Id): ResolvedMarkType {
    const dataSource = scratchDataSource(sheet.dataSourceId, fields);
    const layer = sheet.layers.find((l) => l.id === layerId) ?? sheet.layers[0];
    const resolve = (pill: Pill | undefined) => (pill ? resolvePill(pill, dataSource) : undefined);

    // A per-measure card is drawn against its own measure, not the last pill on the shelf
    let x = sheet.columns.at(-1);
    let y = sheet.rows.at(-1);
    if (layer.pillId) {
        const own = (pill: Pill) => pill.id === layer.pillId;
        x = sheet.columns.find(own) ?? x;
        y = sheet.rows.find(own) ?? y;
    }
    const inner = { x: resolve(x), y: resolve(y) };

    // 1. A map: generated-style longitude on Columns and latitude on Rows (either way round)
    if (isLatLong(inner.x, inner.y) || isLatLong(inner.y, inner.x)) {
        const onCard = sheetPills(sheet)
            .filter(({ location }) => location.shelf === 'marks' && location.layerId === layer.id)
            .map((located) => fields.find((field) => field.id === located.pill.field));
        return onCard.some(isPolygonGeo) ? 'map' : 'circle';
    }

    // 2. A date against a measure axis
    if (
        (isDate(inner.x) && isMeasureAxis(inner.y)) ||
        (isDate(inner.y) && isMeasureAxis(inner.x))
    ) {
        return 'line';
    }

    // 3. and 4. Axes
    if (isAxis(inner.x) && isAxis(inner.y)) return 'circle';
    if (isAxis(inner.x) || isAxis(inner.y)) return 'bar';

    // 5. Headers only, colored by a measure
    const color = resolve(layer.encodings.color);
    if (color?.role === 'measure' && color.kind === 'continuous') return 'square';

    return 'text';
}

function isLatLong(longitude?: ResolvedPill, latitude?: ResolvedPill): boolean {
    return longitude?.field?.geoRole === 'longitude' && latitude?.field?.geoRole === 'latitude';
}

function isDate(pill?: ResolvedPill): boolean {
    return pill !== undefined && pill.role === 'dimension' && isDateType(pill.dataType);
}

// Continuous pills draw an axis
function isAxis(pill?: ResolvedPill): boolean {
    return pill?.kind === 'continuous';
}

// An axis that isn't a date: a measure or a continuous number dimension
function isMeasureAxis(pill?: ResolvedPill): boolean {
    return isAxis(pill) && !isDate(pill);
}
