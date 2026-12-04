// @vitest-environment node
// k-means against scikit-learn (KMeans with 200 restarts, calinski_harabasz_score) on
// SUM(Sales) × SUM(Profit) per customer of fixtures/orders.csv, numbers in
// reference/expected.ts. And on seeded synthetic groups whose members are known.
import {
    autoKMeans,
    calinskiHarabasz,
    kMeans,
    maxAutoK,
    random,
    standardise,
    totalSumOfSquares,
    type KMeansResult,
} from './kmeans.ts';
import { reference } from './reference/expected.ts';

// Two labellings are the same partition when they agree up to renaming the clusters
function samePartition(a: readonly number[], b: readonly number[]): boolean {
    const forward = new Map<number, number>();
    const backward = new Map<number, number>();
    return a.every((label, i) => {
        if ((forward.get(label) ?? b[i]) !== b[i]) return false;
        if ((backward.get(b[i]) ?? label) !== label) return false;
        forward.set(label, b[i]);
        backward.set(b[i], label);
        return true;
    });
}

const customers = reference.customers;
const points = customers.points.map((p) => [...p]);
const z = standardise(points).points;
const sklearn = customers.kmeans;

describe('orders.csv per customer, against scikit-learn', () => {
    it('standardises to mean 0 and population SD 1', () => {
        for (let j = 0; j < 2; j++) {
            const column = z.map((p) => p[j]);
            const mean = column.reduce((a, b) => a + b, 0) / column.length;
            const sd = Math.sqrt(column.reduce((a, b) => a + (b - mean) ** 2, 0) / column.length);
            expect(mean).toBeCloseTo(0, 12);
            expect(sd).toBeCloseTo(1, 12);
        }
    });

    it.each(Object.keys(sklearn.ch).map(Number))(
        'k = %i: the same within sum of squares and Calinski-Harabasz index',
        (k) => {
            const key = String(k) as keyof typeof sklearn.ch;
            const result = kMeans(z, k);
            expect(result.within).toBeCloseTo(sklearn.inertia[key], 9);
            expect(calinskiHarabasz(z, result)).toBeCloseTo(sklearn.ch[key], 9);
            expect(samePartition(result.labels, sklearn.labels[key])).toBe(true);
        },
    );

    it('automatic k stays at or under √(n/2) and picks the best index there', () => {
        expect(maxAutoK(points.length)).toBe(2);
        const { best, scores } = autoKMeans(z);
        expect(scores.map((s) => s.k)).toEqual([2]);
        expect(best.k).toBe(2);
        expect(samePartition(best.labels, sklearn.labels['2'])).toBe(true);
        // The two clusters: the five biggest spenders, and everyone else
        const sizes = [0, 1].map((c) => best.labels.filter((l) => l === c).length).sort();
        expect(sizes).toEqual([5, 7]);
        const big = customers.names.filter(
            (_, i) => best.labels[i] === best.labels[customers.names.indexOf('Jonas Müller')],
        );
        expect(big).toEqual([
            'Anna de Vries',
            'Dmitri Volkov',
            'Hiro Tanaka',
            'Jonas Müller',
            'Mateo Alvarez',
        ]);
    });
});

// Gaussian noise from the seeded generator (Box-Muller)
function gaussian(next: () => number): number {
    return Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

// Groups around known centres, shuffled so the order says nothing about membership
function blobs(centres: number[][], each: number, spread: number, seed: number) {
    const next = random(seed);
    const rows = centres.flatMap((centre, group) =>
        Array.from({ length: each }, () => ({
            point: centre.map((c) => c + spread * gaussian(next)),
            group,
        })),
    );
    for (let i = rows.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [rows[i], rows[j]] = [rows[j], rows[i]];
    }
    return rows;
}

describe('synthetic groups', () => {
    const centres = [
        [0, 0, 0],
        [10, 2, -4],
        [-3, 9, 5],
        [6, -8, 8],
    ];
    const rows = blobs(centres, 30, 1.2, 7);
    const data = standardise(rows.map((r) => r.point)).points;
    const truth = rows.map((r) => r.group);

    it('finds the four groups and their members on its own', () => {
        const { best, scores } = autoKMeans(data);
        // √(120 / 2) ≈ 7.7: k from 2 to 7
        expect(scores.map((s) => s.k)).toEqual([2, 3, 4, 5, 6, 7]);
        expect(best.k).toBe(4);
        expect(samePartition(best.labels, truth)).toBe(true);
    });

    it('splits the sum of squares into between and within', () => {
        const result: KMeansResult = kMeans(data, 4);
        const total = totalSumOfSquares(data);
        const between = total - result.within;
        expect(between / total).toBeGreaterThan(0.9);
        // Centres are the means of their members
        result.centres.forEach((centre, c) => {
            const members = data.filter((_, i) => result.labels[i] === c);
            centre.forEach((v, j) =>
                expect(v).toBeCloseTo(members.reduce((a, p) => a + p[j], 0) / members.length, 12),
            );
        });
    });

    it('is deterministic: the same marks give the same clusters', () => {
        const first = kMeans(data, 5);
        const again = kMeans(data, 5);
        expect(again.labels).toEqual(first.labels);
        expect(again.within).toBe(first.within);
    });

    it('takes the k it is given', () => {
        expect(kMeans(data, 6).k).toBe(6);
        expect(new Set(kMeans(data, 6).labels).size).toBe(6);
    });
});
