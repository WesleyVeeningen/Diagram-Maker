// Trend models fitted by least squares (filters-analytics.md §4.5).
//
// Every model is a linear fit after a transform:
//   linear       y      = b0 + b1·x
//   logarithmic  y      = b0 + b1·ln x          (x > 0)
//   exponential  ln y   = b0 + b1·x             (y > 0)
//   power        ln y   = b0 + b1·ln x          (x > 0, y > 0)
//   polynomial   y      = b0 + b1·x + … + bd·x^d
// R² and the p-value (F test of the model against a constant) are those of the fit in the
// transformed space, like regr_r2(ln y, x) for exponential. Points a model can't take
// (log of zero or less) are dropped, and counted.
//
// The fit runs on x centred and scaled to about -1..1 and is solved by Householder QR, so
// a degree 8 polynomial over dates in milliseconds still solves cleanly.
import { fSurvival, studentTQuantile } from './stats.ts';

export type TrendModelType = 'linear' | 'logarithmic' | 'exponential' | 'power' | 'polynomial';

export interface TrendModel {
    type: TrendModelType;
    // Polynomial only, 2 to 8
    degree?: number;
    forceZeroIntercept?: boolean;
}

export interface TrendFit {
    model: TrendModel;
    // Points used, and points the model had to drop (log of a value <= 0)
    n: number;
    dropped: number;
    // Coefficients for x in its own units, lowest power first. For exponential and power
    // the fit is of ln y, so y = e^b0 · e^(b1·x) and y = e^b0 · x^b1.
    coefficients: number[];
    rSquared: number;
    pValue: number;
    // Degrees of freedom of the model and of the residuals, SSE and MSE (Describe Trend Model)
    dfModel: number;
    dfResidual: number;
    sse: number;
    mse: number;
    predict(x: number): number;
    // Confidence interval of the fitted line at x, or null without residual freedom
    interval(x: number, level: number): [number, number] | null;
    equation(format: (value: number) => string): string;
}

const logX = (type: TrendModelType) => type === 'logarithmic' || type === 'power';
const logY = (type: TrendModelType) => type === 'exponential' || type === 'power';

// Least squares through Householder QR. Returns R (upper triangular, k × k) and the
// coefficients, or null when the columns are dependent.
function solveLeastSquares(
    columns: number[][],
    y: number[],
): { coefficients: number[]; r: number[][] } | null {
    const k = columns.length;
    const n = y.length;
    const a = columns.map((column) => [...column]);
    const b = [...y];
    for (let j = 0; j < k; j++) {
        let norm = 0;
        for (let i = j; i < n; i++) norm += a[j][i] ** 2;
        norm = Math.sqrt(norm);
        if (norm === 0) return null;
        const alpha = a[j][j] > 0 ? -norm : norm;
        const v = new Array<number>(n).fill(0);
        for (let i = j; i < n; i++) v[i] = a[j][i];
        v[j] -= alpha;
        let vv = 0;
        for (let i = j; i < n; i++) vv += v[i] ** 2;
        if (vv === 0) continue;
        const reflect = (column: number[]) => {
            let dot = 0;
            for (let i = j; i < n; i++) dot += v[i] * column[i];
            const scale = (2 * dot) / vv;
            for (let i = j; i < n; i++) column[i] -= scale * v[i];
        };
        for (let c = j; c < k; c++) reflect(a[c]);
        reflect(b);
    }
    const r = Array.from({ length: k }, (_, i) =>
        Array.from({ length: k }, (_, j) => (j >= i ? a[j][i] : 0)),
    );
    const scale = Math.max(...r.map((row, i) => Math.abs(row[i])));
    const coefficients = new Array<number>(k).fill(0);
    for (let i = k - 1; i >= 0; i--) {
        if (Math.abs(r[i][i]) <= scale * 1e-12) return null;
        let total = b[i];
        for (let j = i + 1; j < k; j++) total -= r[i][j] * coefficients[j];
        coefficients[i] = total / r[i][i];
    }
    return { coefficients, r };
}

// (RᵀR)⁻¹ = (XᵀX)⁻¹ from the upper triangular R
function inverseGram(r: number[][]): number[][] {
    const k = r.length;
    // R⁻¹ by back substitution, column by column
    const inv = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (let c = 0; c < k; c++) {
        for (let i = k - 1; i >= 0; i--) {
            let total = i === c ? 1 : 0;
            for (let j = i + 1; j < k; j++) total -= r[i][j] * inv[j][c];
            inv[i][c] = total / r[i][i];
        }
    }
    // R⁻¹ R⁻ᵀ
    return Array.from({ length: k }, (_, i) =>
        Array.from({ length: k }, (_, j) => {
            let total = 0;
            for (let m = 0; m < k; m++) total += inv[i][m] * inv[j][m];
            return total;
        }),
    );
}

// Σ c_i·((x - shift) / scale)^i as plain coefficients of x
function expandPolynomial(scaled: number[], shift: number, scale: number): number[] {
    const result = new Array<number>(scaled.length).fill(0);
    scaled.forEach((coefficient, power) => {
        // ((x - shift) / scale)^power = Σ_j C(power, j) x^j (-shift)^(power - j) / scale^power
        let choose = 1;
        for (let j = 0; j <= power; j++) {
            if (j > 0) choose = (choose * (power - j + 1)) / j;
            result[j] += (coefficient * choose * (-shift) ** (power - j)) / scale ** power;
        }
    });
    return result;
}

export function fitTrend(
    points: readonly { x: number; y: number }[],
    model: TrendModel,
): TrendFit | null {
    const { type } = model;
    const degree = type === 'polynomial' ? Math.min(8, Math.max(2, model.degree ?? 2)) : 1;
    const intercept = !model.forceZeroIntercept;

    const xs: number[] = [];
    const ys: number[] = [];
    let dropped = 0;
    for (const { x, y } of points) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if ((logX(type) && x <= 0) || (logY(type) && y <= 0)) {
            dropped++;
            continue;
        }
        xs.push(logX(type) ? Math.log(x) : x);
        ys.push(logY(type) ? Math.log(y) : y);
    }
    const n = xs.length;
    const k = degree + (intercept ? 1 : 0);
    if (n < k + 1) return null;

    // Centre and scale x. A forced zero intercept must keep x = 0 where it is.
    let low = Infinity;
    let high = -Infinity;
    for (const x of xs) {
        if (x < low) low = x;
        if (x > high) high = x;
    }
    const shift = intercept ? (low + high) / 2 : 0;
    const scale = Math.max(Math.abs(high - shift), Math.abs(low - shift)) || 1;
    const powers = Array.from({ length: degree + 1 }, (_, p) => p).filter(
        (p) => intercept || p > 0,
    );
    const basis = (x: number) => powers.map((p) => ((x - shift) / scale) ** p);
    const columns = powers.map((p) => xs.map((x) => ((x - shift) / scale) ** p));

    const solved = solveLeastSquares(columns, ys);
    if (!solved) return null;
    const scaled = new Array<number>(degree + 1).fill(0);
    powers.forEach((p, i) => (scaled[p] = solved.coefficients[i]));
    const coefficients = expandPolynomial(scaled, shift, scale);

    const fitted = (t: number) => {
        let total = 0;
        const u = (t - shift) / scale;
        for (let p = scaled.length - 1; p >= 0; p--) total = total * u + scaled[p];
        return total;
    };

    let sse = 0;
    for (let i = 0; i < n; i++) sse += (ys[i] - fitted(xs[i])) ** 2;
    const average = ys.reduce((a, b) => a + b, 0) / n;
    let sst = 0;
    for (const y of ys) sst += intercept ? (y - average) ** 2 : y ** 2;
    const dfModel = degree;
    const dfResidual = n - k;
    const mse = dfResidual > 0 ? sse / dfResidual : NaN;
    const rSquared = sst > 0 ? 1 - sse / sst : 1;
    const f = (sst - sse) / dfModel / mse;
    const pValue = dfResidual > 0 ? (sse === 0 ? 0 : fSurvival(f, dfModel, dfResidual)) : NaN;

    const gram = inverseGram(solved.r);
    const toX = (x: number) => (logX(type) ? Math.log(x) : x);
    const fromY = (y: number) => (logY(type) ? Math.exp(y) : y);

    return {
        model: { ...model, degree: type === 'polynomial' ? degree : undefined },
        n,
        dropped,
        coefficients,
        rSquared,
        pValue,
        dfModel,
        dfResidual,
        sse,
        mse,
        predict: (x) => (logX(type) && x <= 0 ? NaN : fromY(fitted(toX(x)))),
        interval(x, level) {
            if (!(dfResidual > 0) || (logX(type) && x <= 0)) return null;
            const v = basis(toX(x));
            let variance = 0;
            for (let i = 0; i < v.length; i++)
                for (let j = 0; j < v.length; j++) variance += v[i] * gram[i][j] * v[j];
            const half =
                studentTQuantile(1 - (1 - level) / 2, dfResidual) * Math.sqrt(mse * variance);
            const center = fitted(toX(x));
            return [fromY(center - half), fromY(center + half)];
        },
        equation(format) {
            const [b0, b1] = coefficients;
            if (type === 'exponential') return `y = ${format(Math.exp(b0))} · e^(${format(b1)}·x)`;
            if (type === 'power') return `y = ${format(Math.exp(b0))} · x^${format(b1)}`;
            // Highest power first, like 0.21·x^2 - 3.4·x + 120
            const term = type === 'logarithmic' ? 'ln(x)' : 'x';
            const parts: string[] = [];
            for (let p = coefficients.length - 1; p >= 0; p--) {
                if (p === 0 && !intercept) continue;
                const c = coefficients[p];
                const variable = p === 0 ? '' : p === 1 ? term : `${term}^${p}`;
                const sign = parts.length === 0 ? (c < 0 ? '-' : '') : c < 0 ? ' - ' : ' + ';
                parts.push(`${sign}${format(Math.abs(c))}${variable ? '·' + variable : ''}`);
            }
            return `y = ${parts.join('')}`;
        },
    };
}
