// Small line glyphs for the palette, drawn on the same 16px grid and stroke as shell/Icon.
// Each one shows what the item draws: a line across bars, a shaded band, a slope.
const paths: Record<string, React.ReactNode> = {
    line: (
        <>
            <path d="M3.5 13.5v-6M8 13.5v-9M12.5 13.5v-4" opacity="0.45" />
            <path d="M1.5 7.5h13" />
        </>
    ),
    band: (
        <>
            <rect
                x="1.5"
                y="5.5"
                width="13"
                height="5"
                rx="1"
                fill="currentColor"
                opacity="0.18"
                stroke="none"
            />
            <path d="M1.5 8h13" />
        </>
    ),
    distribution: (
        <>
            <rect
                x="1.5"
                y="4"
                width="13"
                height="8"
                rx="1"
                fill="currentColor"
                opacity="0.12"
                stroke="none"
            />
            <rect
                x="1.5"
                y="6"
                width="13"
                height="4"
                rx="1"
                fill="currentColor"
                opacity="0.2"
                stroke="none"
            />
            <path d="M1.5 4h13M1.5 12h13" />
        </>
    ),
    trend: (
        <>
            <circle cx="3.5" cy="11" r="1" fill="currentColor" stroke="none" opacity="0.55" />
            <circle cx="7" cy="9.5" r="1" fill="currentColor" stroke="none" opacity="0.55" />
            <circle cx="10" cy="6" r="1" fill="currentColor" stroke="none" opacity="0.55" />
            <circle cx="12.5" cy="5.5" r="1" fill="currentColor" stroke="none" opacity="0.55" />
            <path d="M1.5 12.5 14.5 3.5" />
        </>
    ),
    totals: <path d="M12 3.5H4l4.5 4.5L4 12.5h8" />,
    forecast: (
        <>
            <rect
                x="8.5"
                y="3.5"
                width="6"
                height="9"
                rx="1"
                fill="currentColor"
                opacity="0.14"
                stroke="none"
            />
            <path d="M1.5 11 4 8.5l2 1.5 2.5-3" />
            <path d="M8.5 7l2.5-1.5 3.5 1" opacity="0.55" />
        </>
    ),
    cluster: (
        <>
            <circle cx="4.5" cy="5" r="1.25" fill="currentColor" stroke="none" />
            <circle cx="6.5" cy="3.5" r="1.25" fill="currentColor" stroke="none" />
            <circle cx="3.5" cy="7.5" r="1.25" fill="currentColor" stroke="none" />
            <circle cx="11" cy="11" r="1.25" fill="currentColor" stroke="none" opacity="0.55" />
            <circle cx="12.5" cy="9" r="1.25" fill="currentColor" stroke="none" opacity="0.55" />
            <circle cx="10" cy="13" r="1.25" fill="currentColor" stroke="none" opacity="0.55" />
        </>
    ),
    box: (
        <>
            <path d="M8 1.5v3M8 11.5v3M6 1.5h4M6 14.5h4" />
            <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
            <path d="M4.5 8.5h7" />
        </>
    ),
    edit: <path d="M3 13l1-3.5 7-7 2.5 2.5-7 7zM9.5 4l2.5 2.5" />,
};

export type GlyphName = keyof typeof paths;

const paletteGlyph: Record<string, GlyphName> = {
    constant: 'line',
    average: 'line',
    medianQuartiles: 'distribution',
    percentile: 'line',
    totals: 'totals',
    averageCI: 'band',
    medianCI: 'band',
    trend: 'trend',
    forecast: 'forecast',
    cluster: 'cluster',
    boxPlot: 'box',
    referenceLine: 'line',
    referenceBand: 'band',
    distributionBand: 'distribution',
};

export function Glyph({ name, size = 16 }: { name: GlyphName; size?: number }) {
    return (
        <svg
            className="dm-icon"
            width={size}
            height={size}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {paths[name]}
        </svg>
    );
}

// The glyph of a palette item, by its key
export function PaletteGlyph({ itemKey, size = 16 }: { itemKey: string; size?: number }) {
    return <Glyph name={paletteGlyph[itemKey] ?? 'line'} size={size} />;
}
