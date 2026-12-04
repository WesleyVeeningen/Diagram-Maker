// @vitest-environment node
// The exponential smoothing maths against statsmodels' ETSModel (additive errors, heuristic
// initial states). reference/reference.py ran once on these series and its numbers are in
// reference/expected.ts: the monthly sales of fixtures/orders.csv, a synthetic monthly
// series with a trend and a yearly season, and a synthetic quarterly series whose season
// grows with the level.
import {
    candidates,
    fitEts,
    fitWith,
    forecastEts,
    heuristicStates,
    modelCode,
    selectModel,
    unfit,
    type Component,
    type EtsModel,
} from './ets.ts';
import { reference } from './reference/expected.ts';

type Series = 'orders' | 'monthly' | 'quarterly';
const periods: Record<Series, number> = { orders: 12, monthly: 12, quarterly: 4 };
const steps: Record<Series, number> = { orders: 12, monthly: 12, quarterly: 8 };

const component = (letter: string): Component =>
    letter === 'A' ? 'additive' : letter === 'M' ? 'multiplicative' : 'none';

function modelOf(code: string, period: number): EtsModel {
    const season = component(code[2]);
    return { trend: component(code[1]), season, period: season === 'none' ? 1 : period };
}

// Relative closeness, for numbers in the hundreds and thousands
function close(actual: number, expected: number, digits = 7) {
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
        Math.max(1e-9, Math.abs(expected)) * 10 ** -digits,
    );
}

const cases = (Object.keys(periods) as Series[]).flatMap((series) =>
    Object.keys(reference[series].ets).map((code) => ({ series, code })),
);

describe('the synthetic series are the ones reference.py built', () => {
    it('monthly: trend, yearly wave and fixed wiggles', () => {
        const built = Array.from(
            { length: 48 },
            (_, t) =>
                200 +
                1.5 * t +
                30 * Math.sin((2 * Math.PI * t) / 12) +
                12 * Math.cos((4 * Math.PI * t) / 12) +
                (((t * 37) % 11) - 5),
        );
        built.forEach((v, i) => close(v, reference.monthly.values[i], 9));
    });

    it('quarterly: a season that grows with the level', () => {
        const factors = [0.8, 1.1, 1.3, 0.8];
        const built = Array.from(
            { length: 20 },
            (_, t) => (100 + 4 * t) * factors[t % 4] + (((t * 13) % 7) - 3),
        );
        built.forEach((v, i) => close(v, reference.quarterly.values[i], 9));
    });
});

describe.each(cases)('$series $code', ({ series, code }) => {
    const values = reference[series].values as readonly number[];
    const expected = reference[series].ets[code as keyof (typeof reference)[typeof series]['ets']];
    const model = modelOf(code, periods[series]);

    it('starts from the same heuristic states', () => {
        const states = heuristicStates(values, model);
        close(states.level, expected.initialLevel, 9);
        if (model.trend !== 'none') close(states.trend, expected.initialTrend, 7);
        expect(states.season).toHaveLength(expected.initialSeason.length);
        states.season.forEach((s, i) => close(s, expected.initialSeason[i], 7));
    });

    it('smooths, scores and forecasts like statsmodels with its parameters', () => {
        const fit = fitWith(values, model, {
            alpha: expected.alpha,
            beta: expected.beta,
            gamma: expected.gamma,
        });
        expect(modelCode(model)).toBe(code);
        fit.fitted.forEach((v, i) => close(v, expected.fitted[i], 7));
        close(fit.sse, expected.sse, 7);
        close(fit.logLik, expected.logLik, 8);
        close(fit.aic, expected.aic, 8);
        const forecast = forecastEts(fit, steps[series], 0.95);
        forecast.forEach((point, i) => close(point.value, expected.forecast[i], 7));
        if ('pi95' in expected) {
            const pi90 = forecastEts(fit, steps[series], 0.9);
            forecast.forEach((point, i) => {
                close(point.low!, expected.pi95.low[i], 7);
                close(point.high!, expected.pi95.high[i], 7);
                close(pi90[i].low!, expected.pi90.low[i], 7);
                close(pi90[i].high!, expected.pi90.high[i], 7);
            });
        }
    });

    it('fits parameters at least as well as statsmodels does', () => {
        const fit = fitEts(values, model)!;
        expect(fit).not.toBeNull();
        // Least squares: never worse than the reference optimum. The grid of starting
        // points can land lower than L-BFGS from one start (quarterly AAA does).
        expect(fit.sse).toBeLessThanOrEqual(expected.sse * (1 + 1e-6));
        expect(fit.aic).toBeLessThanOrEqual(expected.aic + 1e-6);
    });
});

describe('automatic model selection', () => {
    it.each(Object.keys(periods) as Series[])(
        '%s: lowest AIC among the models the data can take',
        (series) => {
            const values = reference[series].values as readonly number[];
            const { best, tried } = selectModel(values, candidates(periods[series], true));
            const fitted = tried.filter((c) => c.fit);
            expect(fitted.map((c) => modelCode(c.model)).sort()).toEqual(
                Object.keys(reference[series].ets).sort(),
            );
            // The reference's best, allowing for the optimiser landing a hair lower
            const ranked = Object.entries(reference[series].ets).sort(
                (a, b) => a[1].aic - b[1].aic,
            );
            expect(modelCode(best!.model)).toBe(ranked[0][0]);
        },
    );

    it('orders: the multiplicative season wins, the 12 months ahead match statsmodels', () => {
        const values = reference.orders.values as readonly number[];
        const { best } = selectModel(values, candidates(12, true));
        expect(modelCode(best!.model)).toBe('ANM');
        const expected = reference.orders.ets.ANM.forecast;
        forecastEts(best!, 12, null).forEach((point, i) =>
            expect(point.value).toBeCloseTo(expected[i], 0),
        );
    });

    it('without seasonality only fits the non-seasonal models', () => {
        const values = reference.monthly.values as readonly number[];
        const { tried } = selectModel(values, candidates(12, false));
        expect(tried.map((c) => modelCode(c.model))).toEqual(['ANN', 'AAN']);
    });
});

describe('what the data can take', () => {
    it('needs five values for any forecast', () => {
        const model = { trend: 'none', season: 'none', period: 1 } as const;
        expect(unfit([1, 2, 3, 4], model)).toBe('needs at least 5 values, has 4');
        expect(unfit([1, 2, 3, 4, 5], model)).toBeNull();
        expect(fitEts([1, 2, 3, 4], model)).toBeNull();
    });

    it('needs two full seasons for a seasonal model', () => {
        const model = { trend: 'none', season: 'additive', period: 12 } as const;
        expect(unfit(new Array(23).fill(5), model)).toBe(
            'a season of 12 needs at least 24 values, has 23',
        );
    });

    it('keeps multiplicative components to positive data', () => {
        const values = [3, 4, 0, 5, 6, 7, 8, 9, 10, 11];
        expect(unfit(values, { trend: 'multiplicative', season: 'none', period: 1 })).toMatch(
            /above zero/,
        );
    });

    it('fits short series from their first values', () => {
        const fit = fitEts([10, 12, 14, 16, 18, 20], {
            trend: 'additive',
            season: 'none',
            period: 1,
        })!;
        expect(fit.initial).toMatchObject({ level: 10, trend: 2 });
        // A straight line continues
        forecastEts(fit, 3, null).forEach((p, i) => expect(p.value).toBeCloseTo(22 + 2 * i, 2));
    });

    it('widens the interval the further it looks', () => {
        const values = reference.monthly.values as readonly number[];
        const fit = fitEts(values, { trend: 'additive', season: 'additive', period: 12 })!;
        const points = forecastEts(fit, 24, 0.95);
        const width = points.map((p) => p.high! - p.low!);
        for (let i = 1; i < width.length; i++) expect(width[i]).toBeGreaterThan(width[i - 1]);
        const narrow = forecastEts(fit, 24, 0.9);
        narrow.forEach((p, i) => expect(p.high! - p.low!).toBeLessThan(width[i]));
    });
});
