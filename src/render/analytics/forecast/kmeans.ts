// k-means clustering (filters-analytics.md §4.8): Lloyd's algorithm from k-means++ seeds,
// on standardised variables, with k picked by the Calinski-Harabasz index.
//
// Deterministic: the seeds come from a fixed-seed generator, and the best of a fixed number
// of restarts (lowest within-cluster sum of squares) wins, so the same marks always give
// the same clusters. Pure; forecast/cluster.ts reads the marks and names the clusters.

// Restarts per k, like scikit-learn's n_init
const RESTARTS = 20;
const MAX_ITERATIONS = 300;
export const SEED = 20_240_501;
export const MAX_AUTO_K = 15;

// mulberry32: a small, fast generator with a 32-bit state
export function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

export type Point = readonly number[];

// z-scores per variable (population standard deviation). A variable that never changes
// becomes all zeros.
export function standardise(points: readonly Point[]): {
    points: number[][];
    mean: number[];
    sd: number[];
} {
    const d = points[0]?.length ?? 0;
    const n = points.length;
    const mean = new Array<number>(d).fill(0);
    const sd = new Array<number>(d).fill(0);
    for (const p of points) for (let j = 0; j < d; j++) mean[j] += p[j] / n;
    for (const p of points) for (let j = 0; j < d; j++) sd[j] += (p[j] - mean[j]) ** 2 / n;
    for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]);
    return {
        points: points.map((p) => p.map((v, j) => (sd[j] > 0 ? (v - mean[j]) / sd[j] : 0))),
        mean,
        sd,
    };
}

function distance2(a: Point, b: Point): number {
    let total = 0;
    for (let j = 0; j < a.length; j++) total += (a[j] - b[j]) ** 2;
    return total;
}

export interface KMeansResult {
    k: number;
    // Cluster index of each point
    labels: number[];
    centres: number[][];
    // Within-cluster sum of squares
    within: number;
}

// k-means++: the first centre at random, each next one with probability ∝ distance² to the
// nearest centre picked so far
function seeds(points: readonly Point[], k: number, next: () => number): number[][] {
    const centres = [[...points[Math.floor(next() * points.length)]]];
    const nearest = points.map((p) => distance2(p, centres[0]));
    while (centres.length < k) {
        const total = nearest.reduce((a, b) => a + b, 0);
        let pick: number;
        if (total > 0) {
            let target = next() * total;
            for (pick = 0; pick < points.length - 1; pick++) {
                target -= nearest[pick];
                if (target <= 0) break;
            }
        } else {
            pick = Math.floor(next() * points.length);
        }
        const centre = [...points[pick]];
        centres.push(centre);
        points.forEach((p, i) => (nearest[i] = Math.min(nearest[i], distance2(p, centre))));
    }
    return centres;
}

function lloyd(points: readonly Point[], start: number[][]): KMeansResult {
    const k = start.length;
    const d = points[0].length;
    let centres = start;
    let labels = new Array<number>(points.length).fill(-1);
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
        let changed = false;
        const next = points.map((p, i) => {
            let best = 0;
            let bestDistance = Infinity;
            centres.forEach((c, j) => {
                const dist = distance2(p, c);
                if (dist < bestDistance) {
                    bestDistance = dist;
                    best = j;
                }
            });
            if (best !== labels[i]) changed = true;
            return best;
        });
        labels = next;
        const sums = Array.from({ length: k }, () => new Array<number>(d).fill(0));
        const counts = new Array<number>(k).fill(0);
        points.forEach((p, i) => {
            counts[labels[i]]++;
            for (let j = 0; j < d; j++) sums[labels[i]][j] += p[j];
        });
        // An empty cluster takes the point furthest from its centre
        for (let j = 0; j < k; j++) {
            if (counts[j] > 0) continue;
            let far = 0;
            let farDistance = -1;
            points.forEach((p, i) => {
                const dist = distance2(p, centres[labels[i]]);
                if (counts[labels[i]] > 1 && dist > farDistance) {
                    farDistance = dist;
                    far = i;
                }
            });
            const from = labels[far];
            counts[from]--;
            for (let x = 0; x < d; x++) sums[from][x] -= points[far][x];
            labels[far] = j;
            counts[j] = 1;
            sums[j] = [...points[far]];
            changed = true;
        }
        centres = sums.map((s, j) => s.map((v) => v / counts[j]));
        if (!changed) break;
    }
    let within = 0;
    points.forEach((p, i) => (within += distance2(p, centres[labels[i]])));
    return { k, labels, centres, within };
}

// The best of RESTARTS runs. Ties keep the earlier run.
export function kMeans(points: readonly Point[], k: number, seed = SEED): KMeansResult {
    const next = random(seed + k);
    let best: KMeansResult | null = null;
    for (let run = 0; run < RESTARTS; run++) {
        const result = lloyd(points, seeds(points, k, next));
        if (!best || result.within < best.within - 1e-12) best = result;
    }
    return best!;
}

// Total sum of squares about the overall mean
export function totalSumOfSquares(points: readonly Point[]): number {
    const d = points[0]?.length ?? 0;
    const mean = new Array<number>(d).fill(0);
    for (const p of points) for (let j = 0; j < d; j++) mean[j] += p[j] / points.length;
    return points.reduce((total, p) => total + distance2(p, mean), 0);
}

// (B / (k − 1)) / (W / (n − k)): between-cluster spread over within-cluster spread
export function calinskiHarabasz(points: readonly Point[], result: KMeansResult): number {
    const n = points.length;
    const between = totalSumOfSquares(points) - result.within;
    if (result.within === 0) return Infinity;
    return between / (result.k - 1) / (result.within / (n - result.k));
}

// The largest k automatic clustering tries: 15, fewer than the points, and at most
// √(n/2) (Mardia's rule of thumb), so a handful of marks doesn't split into pairs
export function maxAutoK(n: number): number {
    return Math.max(2, Math.min(MAX_AUTO_K, n - 1, Math.floor(Math.sqrt(n / 2))));
}

export interface ClusterChoice {
    best: KMeansResult;
    // The index for every k tried, in order
    scores: { k: number; ch: number }[];
}

// k picked by the largest Calinski-Harabasz index among 2..maxAutoK(n). The first wins a tie.
export function autoKMeans(points: readonly Point[], seed = SEED): ClusterChoice {
    const scores: { k: number; ch: number }[] = [];
    let best: KMeansResult | null = null;
    let bestScore = -Infinity;
    for (let k = 2; k <= maxAutoK(points.length); k++) {
        const result = kMeans(points, k, seed);
        const ch = calinskiHarabasz(points, result);
        scores.push({ k, ch });
        if (ch > bestScore) {
            bestScore = ch;
            best = result;
        }
    }
    return { best: best!, scores };
}
