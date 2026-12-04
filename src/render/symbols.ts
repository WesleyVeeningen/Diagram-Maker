// Glyph paths for shape marks, centred on (0, 0). Shared by both backends so the Canvas
// and SVG output draw the same outline.

import {
    symbol,
    symbolCircle,
    symbolCross,
    symbolDiamond,
    symbolSquare,
    symbolStar,
    symbolTimes,
    symbolTriangle,
    symbolWye,
    type SymbolType,
} from 'd3-shape';
import type { SymbolName } from './types.ts';

const TYPES: Record<SymbolName, SymbolType> = {
    circle: symbolCircle,
    square: symbolSquare,
    triangle: symbolTriangle,
    diamond: symbolDiamond,
    cross: symbolCross,
    wye: symbolWye,
    star: symbolStar,
    times: symbolTimes,
};

const cache = new Map<string, string>();

export function symbolPath(name: SymbolName, size: number): string {
    const k = `${name}:${Math.round(size * 10)}`;
    let d = cache.get(k);
    if (d === undefined) {
        d = symbol(TYPES[name], size)() ?? '';
        cache.set(k, d);
    }
    return d;
}
