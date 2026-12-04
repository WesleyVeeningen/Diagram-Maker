// Summary statistics and the distributions behind confidence intervals and p-values.
// Pure functions over plain number arrays. Quantiles interpolate the way DuckDB's
// quantile_cont does (type 7), so the numbers match the engine's own.

export function sum(values: readonly number[]): number {
    let total = 0;
    for (const value of values) total += value;
    return total;
}

export function mean(values: readonly number[]): number {
    return values.length === 0 ? NaN : sum(values) / values.length;
}

export function min(values: readonly number[]): number {
    let low = Infinity;
    for (const value of values) if (value < low) low = value;
    return values.length === 0 ? NaN : low;
}

export function max(values: readonly number[]): number {
    let high = -Infinity;
    for (const value of values) if (value > high) high = value;
    return values.length === 0 ? NaN : high;
}

export function sorted(values: readonly number[]): number[] {
    return [...values].sort((a, b) => a - b);
}

// Linear interpolation between the closest ranks, p in 0..1 (quantile_cont)
export function quantileSorted(ascending: readonly number[], p: number): number {
    const n = ascending.length;
    if (n === 0) return NaN;
    const position = (n - 1) * Math.min(1, Math.max(0, p));
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    const weight = position - lower;
    return ascending[lower] + (ascending[upper] - ascending[lower]) * weight;
}

export function quantile(values: readonly number[], p: number): number {
    return quantileSorted(sorted(values), p);
}

export function median(values: readonly number[]): number {
    return quantile(values, 0.5);
}

// Sample (n - 1, stddev_samp) or population (n, stddev_pop) standard deviation
export function stddev(values: readonly number[], sample: boolean): number {
    const n = values.length;
    if (n === 0 || (sample && n < 2)) return NaN;
    const average = mean(values);
    let squares = 0;
    for (const value of values) squares += (value - average) ** 2;
    return Math.sqrt(squares / (sample ? n - 1 : n));
}

// ─── Distributions ───────────────────────────────────────────────────────────────────

// ln Γ(x), Lanczos approximation (g = 7, n = 9), good to ~15 digits for x > 0
const LANCZOS = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
];

export function logGamma(x: number): number {
    if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
    const z = x - 1;
    let a = LANCZOS[0];
    const t = z + 7.5;
    for (let i = 1; i < 9; i++) a += LANCZOS[i] / (z + i);
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

// Continued fraction for the incomplete beta function (Numerical Recipes, betacf)
function betaContinuedFraction(a: number, b: number, x: number): number {
    const tiny = 1e-300;
    let c = 1;
    let d = 1 - ((a + b) * x) / (a + 1);
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 300; m++) {
        const m2 = 2 * m;
        let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
        d = 1 + aa * d;
        if (Math.abs(d) < tiny) d = tiny;
        c = 1 + aa / c;
        if (Math.abs(c) < tiny) c = tiny;
        d = 1 / d;
        h *= d * c;
        aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
        d = 1 + aa * d;
        if (Math.abs(d) < tiny) d = tiny;
        c = 1 + aa / c;
        if (Math.abs(c) < tiny) c = tiny;
        d = 1 / d;
        const step = d * c;
        h *= step;
        if (Math.abs(step - 1) < 1e-15) break;
    }
    return h;
}

// Regularized incomplete beta I_x(a, b)
export function incompleteBeta(x: number, a: number, b: number): number {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const front = Math.exp(
        logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
    );
    if (x < (a + 1) / (a + b + 2)) return (front * betaContinuedFraction(a, b, x)) / a;
    return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}

// P(T <= t) for Student's t with `df` degrees of freedom
export function studentTCdf(t: number, df: number): number {
    const tail = 0.5 * incompleteBeta(df / (df + t * t), df / 2, 0.5);
    return t >= 0 ? 1 - tail : tail;
}

// The t with P(T <= t) = p. Bisection on the CDF: slow-ish, exact enough, never diverges.
export function studentTQuantile(p: number, df: number): number {
    if (!(df > 0) || !(p > 0 && p < 1)) return NaN;
    if (p === 0.5) return 0;
    let low = -1e3;
    let high = 1e3;
    for (let i = 0; i < 200; i++) {
        const middle = (low + high) / 2;
        if (studentTCdf(middle, df) < p) low = middle;
        else high = middle;
        if (high - low < 1e-12) break;
    }
    return (low + high) / 2;
}

// P(F > f) for the F distribution: the p-value of an F test
export function fSurvival(f: number, df1: number, df2: number): number {
    if (!(f > 0)) return 1;
    if (!Number.isFinite(f)) return 0;
    return incompleteBeta(df2 / (df2 + df1 * f), df2 / 2, df1 / 2);
}

// P(X <= k) for X ~ Binomial(n, 1/2)
function binomialHalfCdf(k: number, n: number): number {
    let total = 0;
    let logChoose = 0;
    for (let i = 0; i <= k; i++) {
        if (i > 0) logChoose += Math.log((n - i + 1) / i);
        total += Math.exp(logChoose + n * Math.log(0.5));
    }
    return total;
}

// Confidence interval around the mean: mean ± t · s / √n
export function meanInterval(values: readonly number[], level: number): [number, number] | null {
    const n = values.length;
    if (n < 2) return null;
    const half =
        studentTQuantile(1 - (1 - level) / 2, n - 1) * (stddev(values, true) / Math.sqrt(n));
    const average = mean(values);
    return [average - half, average + half];
}

// Distribution-free interval around the median from order statistics: the widest pair of
// ranks (j, n + 1 - j) whose binomial coverage is still at least `level`
export function medianInterval(values: readonly number[], level: number): [number, number] | null {
    const n = values.length;
    if (n < 2) return null;
    const ascending = sorted(values);
    let rank = 0;
    for (let j = 1; j <= Math.floor(n / 2); j++) {
        // Coverage of [x(j), x(n + 1 - j)] = 1 - 2 · P(X <= j - 1)
        if (1 - 2 * binomialHalfCdf(j - 1, n) >= level) rank = j;
        else break;
    }
    // Too few values for the level: fall back to the full range
    if (rank === 0) return [ascending[0], ascending[n - 1]];
    return [ascending[rank - 1], ascending[n - rank]];
}
