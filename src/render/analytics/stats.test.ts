// The distributions behind confidence intervals and p-values, against SciPy values
// (scipy.stats 1.17: t.ppf, f.sf) written down here.
import { fitTrend } from './regression.ts';
import {
    fSurvival,
    medianInterval,
    quantile,
    stddev,
    studentTCdf,
    studentTQuantile,
} from './stats.ts';

describe('stats', () => {
    it('matches SciPy for Student t and F', () => {
        expect(studentTQuantile(0.975, 9)).toBeCloseTo(2.262157162798205, 9);
        expect(studentTQuantile(0.975, 49)).toBeCloseTo(2.0095752371292392, 9);
        expect(studentTQuantile(0.975, 3)).toBeCloseTo(3.1824463052837078, 9);
        expect(studentTCdf(0, 5)).toBeCloseTo(0.5, 12);
        expect(fSurvival(3.2, 2, 7)).toBeCloseTo(0.10303300010931195, 10);
        expect(fSurvival(0, 2, 7)).toBe(1);
    });

    it('interpolates quantiles like quantile_cont', () => {
        expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75, 12);
        expect(quantile([5], 0.9)).toBe(5);
        expect(stddev([2, 4, 4, 4, 5, 5, 7, 9], false)).toBe(2);
        expect(stddev([1], true)).toBeNaN();
    });

    it('picks order statistics for a median interval', () => {
        // n = 10: ranks 2 and 9 cover 97.9%, ranks 3 and 8 only 89.1%
        const values = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
        expect(medianInterval(values, 0.95)).toEqual([2, 9]);
        expect(medianInterval(values, 0.8)).toEqual([3, 8]);
    });
});

describe('fitTrend', () => {
    it('recovers an exact line and has nothing left to explain', () => {
        const fit = fitTrend(
            [0, 1, 2, 3].map((x) => ({ x, y: 3 + 2 * x })),
            { type: 'linear' },
        )!;
        expect(fit.coefficients[0]).toBeCloseTo(3, 10);
        expect(fit.coefficients[1]).toBeCloseTo(2, 10);
        expect(fit.rSquared).toBeCloseTo(1, 12);
        expect(fit.pValue).toBeLessThan(1e-12);
        expect(fit.equation((v) => String(Math.round(v * 100) / 100))).toBe('y = 2·x + 3');
    });

    it('solves a degree 8 polynomial over dates in days', () => {
        const day0 = Date.UTC(2023, 0, 1) / 86_400_000;
        const points = Array.from({ length: 30 }, (_, i) => ({
            x: day0 + i * 20,
            y: Math.sin(i / 4) * 100 + i,
        }));
        const fit = fitTrend(points, { type: 'polynomial', degree: 8 });
        expect(fit).not.toBeNull();
        expect(fit!.rSquared).toBeGreaterThan(0.9);
        expect(Number.isFinite(fit!.predict(day0 + 300))).toBe(true);
    });

    it('drops values a log model can’t take, and forces the intercept through zero', () => {
        const fit = fitTrend(
            [
                { x: 0, y: 1 },
                { x: 1, y: 2 },
                { x: 2, y: 4 },
                { x: 3, y: 8 },
            ],
            { type: 'logarithmic' },
        )!;
        expect(fit.n).toBe(3);
        expect(fit.dropped).toBe(1);

        const through = fitTrend(
            [1, 2, 3, 4].map((x) => ({ x, y: 2 * x + 0.1 })),
            { type: 'linear', forceZeroIntercept: true },
        )!;
        expect(through.coefficients[0]).toBe(0);
        expect(through.predict(0)).toBe(0);
    });
});
