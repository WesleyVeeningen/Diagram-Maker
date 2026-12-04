// The Automatic mark type (vizql.md §3). It depends on the innermost pill of Rows and
// Columns. #17 (Show Me) owns the shared rule; this is the compiler's copy until #19
// wires the two together, and its tests pin down the same table.
import type { GeoRole } from '../spec/index.ts';
import type { ResolvedMarkType } from './types.ts';

export interface InnerPill {
    continuous: boolean;
    // A continuous date dimension (a truncation or an exact date)
    continuousDate: boolean;
    geoRole?: GeoRole;
}

const polygonRoles: GeoRole[] = ['country', 'state', 'county', 'postcode'];

export function automaticMarkType(
    x: InnerPill | undefined,
    y: InnerPill | undefined,
    // Discrete geo roles on the Marks card, and whether Color holds a continuous pill
    card: { geoRoles: GeoRole[]; continuousColor: boolean },
): ResolvedMarkType {
    // Generated latitude × longitude: a filled map for areas, otherwise circles
    const roles = [x?.geoRole, y?.geoRole];
    if (roles.includes('latitude') && roles.includes('longitude')) {
        return card.geoRoles.some((role) => polygonRoles.includes(role)) ? 'map' : 'circle';
    }

    const xQ = x?.continuous ?? false;
    const yQ = y?.continuous ?? false;
    // A continuous date against a measure is a line. Checked before Q × Q, because a
    // continuous date is itself Q.
    if ((xQ && y?.continuousDate) || (yQ && x?.continuousDate)) return 'line';
    if (xQ && yQ) return 'circle';
    if (xQ || yQ) return 'bar';
    if (card.continuousColor) return 'square';
    return 'text';
}
