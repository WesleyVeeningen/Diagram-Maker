// Dashboard size modes (docs/recon/dashboards-sharing.md §1.3) and the presets offered for
// a fixed size. Pure.
import type { DashboardSize } from '../../spec/index.ts';
import type { Size } from './types.ts';

export interface SizePreset {
    id: string;
    name: string;
    width: number;
    height: number;
}

// Our own list of common screens and pages. Pages are at 96 dpi, portrait.
export const sizePresets: SizePreset[] = [
    { id: 'desktop', name: 'Desktop', width: 1280, height: 800 },
    { id: 'laptop', name: 'Laptop', width: 1024, height: 768 },
    { id: 'wide', name: 'Wide screen', width: 1600, height: 900 },
    { id: 'tablet', name: 'Tablet', width: 768, height: 1024 },
    { id: 'phone', name: 'Phone', width: 390, height: 844 },
    { id: 'letter', name: 'Letter page', width: 816, height: 1056 },
    { id: 'a4', name: 'A4 page', width: 794, height: 1123 },
];

// The preset a fixed size matches, if any
export function presetOf(size: DashboardSize): SizePreset | undefined {
    if (size.mode !== 'fixed') return undefined;
    return sizePresets.find((p) => p.width === size.width && p.height === size.height);
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// The canvas size for a viewport. `min` is the smallest size the tiled layout fits in:
// automatic and range never go below it (the canvas scrolls instead), fixed keeps its size
// and lets the tiles squeeze or clip.
export function canvasSize(size: DashboardSize, viewport: Size, min: Size): Size {
    if (size.mode === 'fixed') return { width: size.width, height: size.height };

    let width = Math.floor(viewport.width);
    let height = Math.floor(viewport.height);
    if (size.mode === 'range') {
        // Below the minimum it scrolls, above the maximum the extra space goes around it
        width = clamp(width, size.minWidth, Math.max(size.minWidth, size.maxWidth));
        height = clamp(height, size.minHeight, Math.max(size.minHeight, size.maxHeight));
    }
    return { width: Math.max(width, min.width), height: Math.max(height, min.height) };
}

// "1280 × 800", "Automatic", "800–1200 × 600–900"
export function describeSize(size: DashboardSize): string {
    if (size.mode === 'automatic') return 'Automatic';
    if (size.mode === 'fixed') {
        const preset = presetOf(size);
        const pixels = `${size.width} × ${size.height}`;
        return preset ? `${preset.name} (${pixels})` : pixels;
    }
    return `${size.minWidth}–${size.maxWidth} × ${size.minHeight}–${size.maxHeight}`;
}
