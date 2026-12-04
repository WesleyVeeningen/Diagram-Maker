// Small stroke glyphs for mark types and Show Me charts, on the same 16px grid as Icon.
// Our own drawings: plain shapes, nothing taken from another product.
import type { ReactNode } from 'react';
import type { ResolvedMarkType } from '../../compiler/index.ts';
import type { ChartId } from '../../showme/index.ts';

export const markGlyphs: Record<ResolvedMarkType, ReactNode> = {
    bar: <path d="M2.5 3.5h7M2.5 8h11M2.5 12.5h5" />,
    line: <path d="M2 12 6 7l3 2.5L14 4" />,
    area: <path d="M2 13.5V10l4-4 3 2.5L14 4v9.5z" />,
    square: (
        <>
            <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="0.75" />
            <rect x="9" y="9" width="4.5" height="4.5" rx="0.75" />
        </>
    ),
    circle: (
        <>
            <circle cx="5" cy="10.5" r="2.25" />
            <circle cx="11" cy="5" r="2.75" />
        </>
    ),
    shape: (
        <>
            <path d="m4.5 2.5 2.5 4.25h-5z" />
            <path d="M9.5 9.5h4v4h-4z" />
            <circle cx="5" cy="11.5" r="2" />
        </>
    ),
    text: <path d="M3 3.5h10M8 3.5v9.5" />,
    map: <path d="M2 4 6 2.5l4 1.5 4-1.5v9.5L10 13.5 6 12l-4 1.5zM6 2.5V12M10 4v9.5" />,
    pie: (
        <>
            <circle cx="8" cy="8" r="5.5" />
            <path d="M8 2.5V8l4.75 2.75" />
        </>
    ),
    gantt: <path d="M2.5 4h5M5.5 8h7M4 12h5" />,
    polygon: <path d="m3 11 2-7 7 1.5 1.5 6.5-6 1z" />,
};

export const chartGlyphs: Record<ChartId, ReactNode> = {
    textTable: <path d="M2.5 4h11M2.5 8h11M2.5 12h11M6 2.5v11" />,
    heatMap: (
        <>
            <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="0.5" />
            <rect x="9" y="2.5" width="4.5" height="4.5" rx="0.5" />
            <rect x="2.5" y="9" width="4.5" height="4.5" rx="0.5" />
            <rect x="9" y="9" width="4.5" height="4.5" rx="0.5" />
        </>
    ),
    highlightTable: (
        <>
            <path d="M2.5 2.5h11v11h-11zM2.5 8h11M8 2.5v11" />
            <path d="M3.75 4h2.75M3.75 5.5h2" />
        </>
    ),
    symbolMap: (
        <>
            <path d="M2 4 6 2.5l4 1.5 4-1.5v9.5L10 13.5 6 12l-4 1.5z" />
            <circle cx="8" cy="7.5" r="1.5" />
        </>
    ),
    filledMap: <path d="M2 4 6 2.5l4 1.5 4-1.5v9.5L10 13.5 6 12l-4 1.5zM6 2.5V12M10 4v9.5" />,
    pie: markGlyphs.pie,
    horizontalBars: markGlyphs.bar,
    stackedBars: <path d="M2.5 3.5h4M6.5 3.5h4M2.5 8h6M8.5 8h5M2.5 12.5h3M5.5 12.5h3" />,
    sideBySideBars: <path d="M3.5 13.5v-5M5.5 13.5v-9M9.5 13.5v-7M11.5 13.5v-4M2 13.5h12" />,
    treemap: <path d="M2.5 2.5h11v11h-11zM9 2.5v11M2.5 9H9M9 7h4.5" />,
    circleView: (
        <>
            <circle cx="4.5" cy="4.5" r="1.5" />
            <circle cx="4.5" cy="11" r="1.5" />
            <circle cx="11" cy="7" r="1.5" />
        </>
    ),
    sideBySideCircles: (
        <>
            <circle cx="4" cy="10" r="1.5" />
            <circle cx="8" cy="5" r="1.5" />
            <circle cx="12" cy="8" r="1.5" />
            <path d="M2 13.5h12" />
        </>
    ),
    continuousLines: markGlyphs.line,
    discreteLines: <path d="M2 11 5 7l2 3 2-4 2 3 3-5M2 13.5h12" />,
    dualLines: <path d="M2 11 6 6l3 2 5-4M2 13 6 10l3 1 5-3" />,
    continuousArea: markGlyphs.area,
    discreteArea: <path d="M2 13.5V9l3-3 3 2 3-4 3 3v6.5z" />,
    dualCombination: <path d="M3.5 13.5v-4M7 13.5v-6M10.5 13.5v-3M2 9l4.5-4 3.5 2.5L14 4" />,
    scatterPlot: (
        <>
            <path d="M2.5 2.5v11h11" />
            <circle cx="6" cy="9.5" r="1" />
            <circle cx="9" cy="6.5" r="1" />
            <circle cx="11.5" cy="4.5" r="1" />
        </>
    ),
    histogram: <path d="M2.5 13.5V9h2.75V5H8v3h2.75v3h2.75v2.5z" />,
    boxAndWhisker: <path d="M8 2.5v3M8 11v2.5M5 5.5h6V11H5zM5 8h6M6.5 2.5h3M6.5 13.5h3" />,
    gantt: markGlyphs.gantt,
    bulletGraph: <path d="M2.5 6h11v4h-11zM2.5 8h7M11 4.5v7" />,
    packedBubbles: (
        <>
            <circle cx="6" cy="9" r="3.5" />
            <circle cx="11.25" cy="5.75" r="2.25" />
            <circle cx="11.5" cy="11.25" r="1.5" />
        </>
    ),
};
