// Our own icon set: 16px box, 1.5 stroke, drawn for the mock in src/ui/theme/mock/shell.html
const paths = {
    text: <path d="M3 4.5h10M3 8h10M3 11.5h6" />,
    number: <path d="M2.5 12.5h11M4 12.5v-2M8 12.5v-4M12 12.5v-2M4 4.5l4 2.5 4-3" />,
    date: (
        <>
            <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" />
            <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" />
        </>
    ),
    geo: (
        <>
            <path d="M8 14s4.5-4.2 4.5-7.5a4.5 4.5 0 1 0-9 0C3.5 9.8 8 14 8 14Z" />
            <circle cx="8" cy="6.5" r="1.5" />
        </>
    ),
    calc: <path d="M5 13.5c1.5 0 2-1 2.3-3l1-6c.3-1.8.8-2.5 2.2-2.5M4.5 7h6" />,
    search: (
        <>
            <circle cx="7" cy="7" r="4.25" />
            <path d="m10.25 10.25 3.25 3.25" />
        </>
    ),
    undo: (
        <>
            <path d="M5.5 3.5 2.5 6.5l3 3" />
            <path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7" />
        </>
    ),
    redo: (
        <>
            <path d="m10.5 3.5 3 3-3 3" />
            <path d="M13.5 6.5h-7a3.5 3.5 0 0 0 0 7H9" />
        </>
    ),
    swap: <path d="M5 2.5v11M2.5 11 5 13.5 7.5 11M11 13.5v-11M8.5 5 11 2.5 13.5 5" />,
    moon: <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z" />,
    sun: (
        <>
            <circle cx="8" cy="8" r="2.75" />
            <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
        </>
    ),
    cols: <path d="M2.5 3.5v9M6.5 3.5v9M10.5 3.5v9M14 3.5v9" />,
    rows: <path d="M3.5 2.5h9M3.5 6.5h9M3.5 10.5h9M3.5 14h9" />,
    chev: <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />,
    color: (
        <>
            <rect x="3" y="3" width="4.25" height="4.25" rx="1" />
            <rect x="8.75" y="3" width="4.25" height="4.25" rx="1" />
            <rect x="3" y="8.75" width="4.25" height="4.25" rx="1" />
            <rect x="8.75" y="8.75" width="4.25" height="4.25" rx="1" />
        </>
    ),
    size: (
        <>
            <rect x="2.5" y="8" width="5" height="5" rx="1" />
            <rect x="6.5" y="2.5" width="7" height="7" rx="1" />
        </>
    ),
    shape: (
        <>
            <circle cx="5" cy="5" r="2.25" />
            <rect x="8.75" y="2.75" width="4.5" height="4.5" rx="0.5" />
            <path d="M5 9.25 7.5 13.5h-5ZM11 9.25v4.5M8.75 11.5h4.5" />
        </>
    ),
    path: <path d="M2.5 12.5 6 6.5l3.5 3 4-6.5" />,
    angle: (
        <>
            <circle cx="8" cy="8" r="5.5" />
            <path d="M8 2.5V8l4.5 3" />
        </>
    ),
    label: <path d="M3.5 13 7 3h2l3.5 10M5 9.5h6" />,
    detail: (
        <>
            <circle cx="4.5" cy="5" r="1.5" />
            <circle cx="11.5" cy="5" r="1.5" />
            <circle cx="4.5" cy="11" r="1.5" />
            <circle cx="11.5" cy="11" r="1.5" />
        </>
    ),
    tooltip: <path d="M2.5 3.5h11v7h-6l-3 3v-3h-2z" />,
    table: (
        <>
            <rect x="2.5" y="3" width="11" height="10" rx="1" />
            <path d="M2.5 6.5h11M2.5 10h11M6.5 3v10" />
        </>
    ),
    plus: <path d="M8 3v10M3 8h10" />,
    sheet: (
        <>
            <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
            <path d="M5 11V8M8 11V5.5M11 11V7" />
        </>
    ),
    dashboard: (
        <>
            <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
            <path d="M8.5 2.5v11M8.5 7.5h5" />
        </>
    ),
    filter: <path d="M2.5 3.5h11l-4.25 5v4.5l-2.5-1.25V8.5z" />,
    braces: (
        <path d="M5.5 2.5c-1.5 0-2 .7-2 2v1.75c0 .9-.5 1.5-1.25 1.75.75.25 1.25.85 1.25 1.75v1.75c0 1.3.5 2 2 2M10.5 2.5c1.5 0 2 .7 2 2v1.75c0 .9.5 1.5 1.25 1.75-.75.25-1.25.85-1.25 1.75v1.75c0 1.3-.5 2-2 2" />
    ),
    close: <path d="m4 4 8 8M12 4l-8 8" />,
    bar: <path d="M2.5 3.5h7M2.5 8h11M2.5 12.5h5" />,
    check: <path d="m3.5 8.5 3 3 6-7" />,
    minus: <path d="M3 8h10" />,
    more: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.5" strokeLinecap="round" />,
    param: <path d="M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M10 3.5v3M6 9.5v3" />,
    hierarchy: <path d="M3.5 3v10M3.5 6h4M3.5 11h4M9 4.5h4.5M9 9.5h4.5" />,
} as const;

export type IconName = keyof typeof paths;

export function Icon({
    name,
    size = 16,
    className,
}: {
    name: IconName;
    size?: number;
    className?: string;
}) {
    return (
        <svg
            className={className ? `dm-icon ${className}` : 'dm-icon'}
            width={size}
            height={size}
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
        >
            {paths[name]}
        </svg>
    );
}
