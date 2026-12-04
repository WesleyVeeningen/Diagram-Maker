// CSS cubic-bezier() timing functions in JS, for transitions drawn on a canvas.

export function parseCubicBezier(css: string): [number, number, number, number] {
    const m = /cubic-bezier\(([^)]+)\)/.exec(css);
    const v = m?.[1].split(',').map(Number) ?? [];
    // Anything else (a keyword such as `linear`) runs linear.
    if (v.length !== 4 || v.some(Number.isNaN)) return [0, 0, 1, 1];
    return [v[0], v[1], v[2], v[3]];
}

/** Progress (0..1) to eased value, solving the curve for x the way browsers do. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s;
    const sampleY = (s: number) => ((ay * s + by) * s + cy) * s;
    const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
    return (t) => {
        if (t <= 0) return 0;
        if (t >= 1) return 1;
        let s = t;
        for (let i = 0; i < 8; i++) {
            const err = sampleX(s) - t;
            if (Math.abs(err) < 1e-6) return sampleY(s);
            const d = slopeX(s);
            if (Math.abs(d) < 1e-6) break;
            s -= err / d;
        }
        // Newton stalled: bisect.
        let lo = 0;
        let hi = 1;
        s = t;
        for (let i = 0; i < 30; i++) {
            const x = sampleX(s);
            if (Math.abs(x - t) < 1e-6) break;
            if (x < t) lo = s;
            else hi = s;
            s = (lo + hi) / 2;
        }
        return sampleY(s);
    };
}
