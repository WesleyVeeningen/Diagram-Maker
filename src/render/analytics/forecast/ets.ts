// Exponential smoothing (ETS with additive errors): simple, Holt (additive trend) and
// Holt-Winters (additive or multiplicative season), filters-analytics.md §4.7.
//
// The recursions are the component form statsmodels' ETSModel runs, with its parameters:
//   ŷ      = (l + b) ⊕ s[t-m]          ⊕ is + for an additive season, × for a multiplicative one
//   l      = α (y ⊖ s[t-m]) + (1 − α)(l + b)
//   b      = β* (l − l[t-1]) + (1 − β*) b
//   s      = γ* (y ⊖ l) + (1 − γ*) s[t-m]
// with β = αβ* and γ = (1 − α)γ*, and each of α, β*, γ* in [0.0001, 0.9999]. A
// multiplicative trend multiplies l by b instead of adding them.
//
// Initial states come from the heuristic of Hyndman et al. §2.6 (statsmodels'
// initialization_method='heuristic'); only the smoothing parameters are fitted, by
// maximum likelihood, which for additive errors is least squares. AIC counts the smoothing
// parameters and σ², like statsmodels: −2 log L + 2(k + 1).
//
// Pure; no DOM, no dates. forecast/series.ts turns marks into the series fitted here.

export type Component = 'none' | 'additive' | 'multiplicative';

export interface EtsModel {
    trend: Component;
    season: Component;
    // Season length; ignored without a season
    period: number;
}

export interface Smoothing {
    alpha: number;
    // Trend and season smoothing in the ETS form (β = αβ*, γ = (1 − α)γ*); 0 when absent
    beta: number;
    gamma: number;
}

export interface InitialStates {
    // l and b just before the first value
    level: number;
    trend: number;
    // The seasonal effect of each position of the first season: season[i] applies to y[i]
    season: number[];
}

export interface EtsFit {
    model: EtsModel;
    smoothing: Smoothing;
    initial: InitialStates;
    n: number;
    fitted: number[];
    sse: number;
    // sse / n: the variance the prediction intervals scale
    mse: number;
    logLik: number;
    aic: number;
    // Smoothing parameters fitted
    k: number;
    rmse: number;
    mae: number;
    // Mean absolute percentage error, null when a value is 0
    mape: number | null;
    // States after the last value
    final: { level: number; trend: number; season: number[] };
}

export interface ForecastPoint {
    value: number;
    // Prediction interval, null when it was not asked for
    low: number | null;
    high: number | null;
}

const LOW = 1e-4;
const HIGH = 1 - 1e-4;

export const hasTrend = (model: EtsModel) => model.trend !== 'none';
export const hasSeason = (model: EtsModel) => model.season !== 'none' && model.period >= 2;

// The short name ETS uses: error, trend, season (A additive, M multiplicative, N none)
export function modelCode(model: EtsModel): string {
    const letter = (c: Component) => (c === 'additive' ? 'A' : c === 'multiplicative' ? 'M' : 'N');
    return `A${letter(model.trend)}${hasSeason(model) ? letter(model.season) : 'N'}`;
}

export function modelName(model: EtsModel): string {
    const trend = model.trend === 'none' ? '' : `${model.trend} trend`;
    const season = hasSeason(model) ? `${model.season} season of ${model.period}` : '';
    if (!trend && !season) return 'Simple exponential smoothing';
    if (!season) return `Holt, ${trend}`;
    return `Holt-Winters, ${[trend || 'no trend', season].join(', ')}`;
}

// Why the data can't take this model, or null when it can
export function unfit(values: readonly number[], model: EtsModel): string | null {
    const n = values.length;
    if (n < MIN_VALUES) return `needs at least ${MIN_VALUES} values, has ${n}`;
    const positive = values.every((v) => v > 0);
    if (model.trend === 'multiplicative' && !positive)
        return 'a multiplicative trend needs every value above zero';
    if (model.season !== 'none') {
        const m = model.period;
        if (m < 2) return 'no season length for this axis';
        const needed = Math.max(2 * m, 10 + 2 * Math.floor(m / 2));
        if (n < needed) return `a season of ${m} needs at least ${needed} values, has ${n}`;
        if (model.season === 'multiplicative' && !positive)
            return 'a multiplicative season needs every value above zero';
    }
    return null;
}

// Fewest values for any forecast
export const MIN_VALUES = 5;

// ─── Initial states ──────────────────────────────────────────────────────────────────

// Centred moving average of window m (pandas rolling(m, center=True)): NaN where the
// window runs off either end
function centredMean(values: readonly number[], m: number): number[] {
    const out = new Array<number>(values.length).fill(NaN);
    const before = Math.floor(m / 2);
    for (let i = 0; i < values.length; i++) {
        const start = i - before;
        const end = start + m;
        if (start < 0 || end > values.length) continue;
        let total = 0;
        for (let j = start; j < end; j++) total += values[j];
        out[i] = total / m;
    }
    return out;
}

// Hyndman et al. §2.6: a 2×m moving average for the trend, the mean detrended value of
// each season position, then a line through the first 10 (deseasonalised) values
export function heuristicStates(values: readonly number[], model: EtsModel): InitialStates {
    let base: readonly number[] = values;
    let season: number[] = [];
    const m = model.period;
    if (hasSeason(model)) {
        const minValues = 10 + 2 * Math.floor(m / 2);
        let cycles = Math.min(5, Math.floor(values.length / m));
        cycles = Math.max(cycles, Math.ceil(minValues / m));
        const series = values.slice(0, m * cycles);
        let trend = centredMean(series, m);
        if (m % 2 === 0) {
            // shift(-1).rolling(2).mean(): the mean of each value and the next
            trend = trend.map((v, i) => (i + 1 < trend.length ? (v + trend[i + 1]) / 2 : NaN));
        }
        const multiplicative = model.season === 'multiplicative';
        season = Array.from({ length: m }, (_, position) => {
            let total = 0;
            let count = 0;
            for (let i = position; i < series.length; i += m) {
                const t = trend[i];
                if (!Number.isFinite(t)) continue;
                total += multiplicative ? series[i] / t : series[i] - t;
                count++;
            }
            return count > 0 ? total / count : NaN;
        });
        const average = season.reduce((a, b) => a + b, 0) / m;
        season = season.map((s) => (multiplicative ? s / average : s - average));
        base = trend.filter(Number.isFinite);
    }
    // Least squares line y = b0 + b1 x through x = 1..10
    const count = Math.min(10, base.length);
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < count; i++) {
        const x = i + 1;
        sx += x;
        sy += base[i];
        sxx += x * x;
        sxy += x * base[i];
    }
    const slope = (count * sxy - sx * sy) / (count * sxx - sx * sx);
    const level = (sy - slope * sx) / count;
    const trend =
        model.trend === 'additive'
            ? slope
            : model.trend === 'multiplicative'
              ? 1 + slope / level
              : 0;
    return { level, trend, season };
}

// Hyndman & Athanasopoulos §7.6, for short non-seasonal series: start at the first value
export function simpleStates(values: readonly number[], model: EtsModel): InitialStates {
    const trend =
        model.trend === 'additive'
            ? values[1] - values[0]
            : model.trend === 'multiplicative'
              ? values[1] / values[0]
              : 0;
    return { level: values[0], trend, season: [] };
}

export function initialStates(values: readonly number[], model: EtsModel): InitialStates {
    return values.length >= 10 ? heuristicStates(values, model) : simpleStates(values, model);
}

// ─── Smoothing ───────────────────────────────────────────────────────────────────────

interface Pass {
    fitted: number[];
    sse: number;
    level: number;
    trend: number;
    // Ring buffer: the seasonal effect for time t sits at t mod m
    season: number[];
}

// One pass over the values with α, β*, γ*. Infinity SSE when a multiplicative state goes
// to zero or below, so the optimiser stays away.
function smooth(
    values: readonly number[],
    model: EtsModel,
    alpha: number,
    betaStar: number,
    gammaStar: number,
    initial: InitialStates,
): Pass {
    const seasonal = hasSeason(model);
    const m = model.period;
    const mulSeason = seasonal && model.season === 'multiplicative';
    const mulTrend = model.trend === 'multiplicative';
    const trended = hasTrend(model);
    const season = seasonal ? [...initial.season] : [];
    let level = initial.level;
    let trend = initial.trend;
    let sse = 0;
    const fitted: number[] = [];
    for (let t = 0; t < values.length; t++) {
        const y = values[t];
        const s = seasonal ? season[t % m] : mulSeason ? 1 : 0;
        const base = !trended ? level : mulTrend ? level * trend : level + trend;
        const yhat = mulSeason ? base * s : base + s;
        fitted.push(yhat);
        const e = y - yhat;
        sse += e * e;
        const next = alpha * (mulSeason ? y / s : y - s) + (1 - alpha) * base;
        if (trended) {
            trend = mulTrend
                ? betaStar * (next / level) + (1 - betaStar) * trend
                : betaStar * (next - level) + (1 - betaStar) * trend;
        }
        level = next;
        if (seasonal) {
            season[t % m] = mulSeason
                ? gammaStar * (y / level) + (1 - gammaStar) * s
                : gammaStar * (y - level) + (1 - gammaStar) * s;
        }
        if (!Number.isFinite(yhat) || (mulSeason && !(s > 0)) || (mulTrend && !(level > 0))) {
            return { fitted, sse: Infinity, level, trend, season };
        }
    }
    return { fitted, sse, level, trend, season };
}

// ─── Optimiser ───────────────────────────────────────────────────────────────────────

const clamp = (v: number) => Math.min(HIGH, Math.max(LOW, v));

// Nelder-Mead on the box [LOW, HIGH]^d: every point is clamped before it is scored
function nelderMead(f: (x: number[]) => number, start: number[], scale = 0.1): number[] {
    const d = start.length;
    const score = (x: number[]) => {
        const v = f(x.map(clamp));
        return Number.isFinite(v) ? v : Number.MAX_VALUE;
    };
    let simplex = [start.map(clamp)];
    for (let i = 0; i < d; i++) {
        const point = [...simplex[0]];
        point[i] = point[i] + scale <= HIGH ? point[i] + scale : point[i] - scale;
        simplex.push(point);
    }
    let scores = simplex.map(score);
    for (let iteration = 0; iteration < 400 * d; iteration++) {
        const order = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
        simplex = order.map((i) => simplex[i]);
        scores = order.map((i) => scores[i]);
        const spread = Math.abs(scores[d] - scores[0]);
        const size = Math.max(
            ...simplex
                .slice(1)
                .map((p) => Math.max(...p.map((v, i) => Math.abs(v - simplex[0][i])))),
        );
        if (size < 1e-9 || spread <= 1e-12 * (Math.abs(scores[0]) + 1e-12)) break;
        const centroid = new Array<number>(d).fill(0);
        for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) centroid[j] += simplex[i][j] / d;
        const along = (t: number) => centroid.map((c, j) => clamp(c + t * (simplex[d][j] - c)));
        const reflected = along(-1);
        const reflectedScore = score(reflected);
        if (reflectedScore < scores[0]) {
            const expanded = along(-2);
            const expandedScore = score(expanded);
            if (expandedScore < reflectedScore) {
                simplex[d] = expanded;
                scores[d] = expandedScore;
            } else {
                simplex[d] = reflected;
                scores[d] = reflectedScore;
            }
            continue;
        }
        if (reflectedScore < scores[d - 1]) {
            simplex[d] = reflected;
            scores[d] = reflectedScore;
            continue;
        }
        const contracted = reflectedScore < scores[d] ? along(-0.5) : along(0.5);
        const contractedScore = score(contracted);
        if (contractedScore < Math.min(scores[d], reflectedScore)) {
            simplex[d] = contracted;
            scores[d] = contractedScore;
            continue;
        }
        // Shrink towards the best point
        for (let i = 1; i <= d; i++) {
            simplex[i] = simplex[i].map((v, j) => clamp(simplex[0][j] + 0.5 * (v - simplex[0][j])));
            scores[i] = score(simplex[i]);
        }
    }
    let best = 0;
    for (let i = 1; i <= d; i++) if (scores[i] < scores[best]) best = i;
    return simplex[best].map(clamp);
}

// Starting points: a coarse grid, the best few refined. Fixed, so a fit is repeatable.
const GRID = [0.05, 0.2, 0.5, 0.8, 0.95];

function optimise(f: (x: number[]) => number, d: number): number[] {
    let starts: number[][] = [[]];
    for (let i = 0; i < d; i++) starts = starts.flatMap((s) => GRID.map((g) => [...s, g]));
    const ranked = starts
        .map((x) => ({ x, v: f(x) }))
        .filter((s) => Number.isFinite(s.v))
        .sort((a, b) => a.v - b.v)
        .slice(0, 4);
    let best: { x: number[]; v: number } | null = null;
    for (const { x } of ranked) {
        const found = nelderMead(f, x);
        const v = f(found);
        if (!best || v < best.v) best = { x: found, v };
    }
    return best?.x ?? new Array<number>(d).fill(0.5);
}

// ─── Fit and forecast ────────────────────────────────────────────────────────────────

function summarise(
    values: readonly number[],
    model: EtsModel,
    smoothing: Smoothing,
    initial: InitialStates,
    pass: Pass,
): EtsFit {
    const n = values.length;
    const k = 1 + (hasTrend(model) ? 1 : 0) + (hasSeason(model) ? 1 : 0);
    const mse = pass.sse / n;
    const logLik = (-n / 2) * (Math.log(2 * Math.PI * mse) + 1);
    let absolute = 0;
    let percent = 0;
    let zero = false;
    values.forEach((y, t) => {
        const e = Math.abs(y - pass.fitted[t]);
        absolute += e;
        if (y === 0) zero = true;
        else percent += e / Math.abs(y);
    });
    const m = model.period;
    // The ring buffer rotated so final.season[j] applies to the j-th value after the last
    const season = hasSeason(model)
        ? Array.from({ length: m }, (_, j) => pass.season[(n + j) % m])
        : [];
    return {
        model,
        smoothing,
        initial,
        n,
        fitted: pass.fitted,
        sse: pass.sse,
        mse,
        logLik,
        aic: -2 * logLik + 2 * (k + 1),
        k,
        rmse: Math.sqrt(mse),
        mae: absolute / n,
        mape: zero ? null : (100 * percent) / n,
        final: { level: pass.level, trend: pass.trend, season },
    };
}

// The fit with these exact smoothing parameters (β and γ in the ETS form)
export function fitWith(
    values: readonly number[],
    model: EtsModel,
    smoothing: Smoothing,
    initial: InitialStates = initialStates(values, model),
): EtsFit {
    const betaStar = hasTrend(model) ? smoothing.beta / smoothing.alpha : 0;
    const gammaStar = hasSeason(model) ? smoothing.gamma / (1 - smoothing.alpha) : 0;
    const pass = smooth(values, model, smoothing.alpha, betaStar, gammaStar, initial);
    return summarise(values, model, smoothing, initial, pass);
}

// Least squares over α, β*, γ*. Null when the data can't take the model.
export function fitEts(values: readonly number[], model: EtsModel): EtsFit | null {
    if (unfit(values, model)) return null;
    const initial = initialStates(values, model);
    const trended = hasTrend(model);
    const seasonal = hasSeason(model);
    const unpack = (x: number[]) => {
        const betaStar = trended ? x[1] : 0;
        const gammaStar = seasonal ? x[trended ? 2 : 1] : 0;
        return { alpha: x[0], betaStar, gammaStar };
    };
    const sse = (x: number[]) => {
        const { alpha, betaStar, gammaStar } = unpack(x.map(clamp));
        return smooth(values, model, alpha, betaStar, gammaStar, initial).sse;
    };
    const best = optimise(sse, 1 + (trended ? 1 : 0) + (seasonal ? 1 : 0));
    const { alpha, betaStar, gammaStar } = unpack(best);
    const pass = smooth(values, model, alpha, betaStar, gammaStar, initial);
    if (!Number.isFinite(pass.sse)) return null;
    const smoothing = { alpha, beta: alpha * betaStar, gamma: (1 - alpha) * gammaStar };
    return summarise(values, model, smoothing, initial, pass);
}

// Variance of the h-step error relative to σ² for the linear models (Hyndman &
// Athanasopoulos table 8.8, as statsmodels writes them). A multiplicative trend or season
// takes its additive counterpart's: an approximation, wider where the season is larger.
export function relativeVariance(fit: EtsFit, h: number): number {
    const { alpha, beta, gamma } = fit.smoothing;
    const trended = hasTrend(fit.model);
    const seasonal = hasSeason(fit.model);
    const m = fit.model.period;
    const k = seasonal ? Math.floor((h - 1) / m) : 0;
    if (!trended && !seasonal) return 1 + alpha ** 2 * (h - 1);
    if (trended && !seasonal)
        return 1 + (h - 1) * (alpha ** 2 + alpha * beta * h + ((beta ** 2 * h) / 6) * (2 * h - 1));
    if (!trended) return 1 + alpha ** 2 * (h - 1) + gamma * k * (2 * alpha + gamma);
    return (
        1 +
        (h - 1) * (alpha ** 2 + alpha * beta * h + (beta ** 2 / 6) * h * (2 * h - 1)) +
        gamma * k * (2 * alpha + gamma + beta * m * (k + 1))
    );
}

// Two-sided normal quantile for the interval levels the spec allows
const Z: Record<string, number> = {
    '0.9': 1.6448536269514722,
    '0.95': 1.959963984540054,
    '0.99': 2.5758293035489004,
};

export function zFor(level: number): number {
    const z = Z[String(level)];
    if (z === undefined) throw new Error(`No interval for level ${level}`);
    return z;
}

// h = 1..steps past the last value
export function forecastEts(fit: EtsFit, steps: number, level: number | null): ForecastPoint[] {
    const { model, final } = fit;
    const seasonal = hasSeason(model);
    const mulSeason = seasonal && model.season === 'multiplicative';
    const points: ForecastPoint[] = [];
    for (let h = 1; h <= steps; h++) {
        const base =
            model.trend === 'additive'
                ? final.level + h * final.trend
                : model.trend === 'multiplicative'
                  ? final.level * final.trend ** h
                  : final.level;
        const s = seasonal ? final.season[(h - 1) % model.period] : mulSeason ? 1 : 0;
        const value = mulSeason ? base * s : base + s;
        if (level === null) {
            points.push({ value, low: null, high: null });
            continue;
        }
        let sd = Math.sqrt(fit.mse * relativeVariance(fit, h));
        if (mulSeason) sd *= s;
        const half = zFor(level) * sd;
        points.push({ value, low: value - half, high: value + half });
    }
    return points;
}

// ─── Model choice ────────────────────────────────────────────────────────────────────

export interface Candidate {
    model: EtsModel;
    fit: EtsFit | null;
    // Why it was left out
    reason?: string;
}

// The models automatic selection tries: no trend or an additive one, with no season or
// either kind. Multiplicative trends are only fitted when asked for (they explode).
export function candidates(period: number, withSeason: boolean): EtsModel[] {
    const trends: Component[] = ['none', 'additive'];
    const seasons: Component[] =
        withSeason && period >= 2 ? ['none', 'additive', 'multiplicative'] : ['none'];
    return trends.flatMap((trend) =>
        seasons.map((season) => ({ trend, season, period: season === 'none' ? 1 : period })),
    );
}

// Every candidate fitted; the chosen one has the lowest AIC among those that fit
export function selectModel(
    values: readonly number[],
    models: EtsModel[],
): { best: EtsFit | null; tried: Candidate[] } {
    const tried: Candidate[] = models.map((model) => {
        const reason = unfit(values, model);
        if (reason) return { model, fit: null, reason };
        const fit = fitEts(values, model);
        return fit ? { model, fit } : { model, fit: null, reason: 'the fit did not converge' };
    });
    let best: EtsFit | null = null;
    for (const { fit } of tried) if (fit && (!best || fit.aic < best.aic)) best = fit;
    return { best, tried };
}
