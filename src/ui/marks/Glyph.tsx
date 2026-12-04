// A glyph from glyphs.tsx, drawn like an Icon (stroke, currentColor)
import type { ReactNode } from 'react';

export function Glyph({ children, size = 16 }: { children: ReactNode; size?: number }) {
    return (
        <svg
            className="dm-icon"
            width={size}
            height={size}
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
        >
            {children}
        </svg>
    );
}
