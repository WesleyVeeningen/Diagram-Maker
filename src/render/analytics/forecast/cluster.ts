// A cluster item on the view (filters-analytics.md §4.8, step 8): the marks are grouped by
// k-means over the item's measures, and the groups go on Color as a Clusters dimension.
// Every mark of the view counts, across panes; totals don't.
import type { PaneLayout as CompiledLayout, QueryPlan } from '../../../compiler/index.ts';
import type { AnalyticsItem, Sheet } from '../../../spec/index.ts';
import type { RenderInput } from '../../compiled.ts';
import type { Row } from '../../types.ts';
import { TOTAL_COLUMN } from '../totals.ts';
import { autoKMeans, kMeans, standardise, totalSumOfSquares, type KMeansResult } from './kmeans.ts';

export type ClusterItem = Extract<AnalyticsItem, { kind: 'cluster' }>;

export const CLUSTER_COLUMN = '$cluster';
export const CLUSTER_CAPTION = 'Clusters';

export interface ClusterSummary {
    item: ClusterItem;
    k: number;
    auto: boolean;
    // Calinski-Harabasz index of each k tried (automatic only)
    scores: { k: number; ch: number }[];
    variables: { column: string; caption: string }[];
    clusters: {
        label: string;
        size: number;
        // Mean of each variable over the cluster's marks, in the variable's own units
        centre: number[];
    }[];
    // Sums of squares of the standardised variables
    between: number;
    within: number;
    total: number;
    // Marks left out because a variable is empty for them
    excluded: number;
}

export interface ClusterOutcome {
    input: RenderInput;
    summary: ClusterSummary | null;
    warnings: string[];
}

export function clusterLabel(index: number): string {
    return `Cluster ${index + 1}`;
}

export function withClusters(options: {
    sheet: Sheet;
    input: RenderInput;
    compiled: { paneLayout: CompiledLayout; plan: QueryPlan };
}): ClusterOutcome {
    const { sheet, input, compiled } = options;
    const item = sheet.analytics.find((a): a is ClusterItem => a.kind === 'cluster');
    if (!item) return { input, summary: null, warnings: [] };
    const warnings: string[] = [];
    if (sheet.analytics.filter((a) => a.kind === 'cluster').length > 1)
        warnings.push('Only the first clustering is drawn');
    const { encoding } = input;
    const caption = (column: string) => encoding.fields?.[column]?.label ?? column;

    // Each variable reads the view's column for that measure
    const measures = compiled.plan.columns.filter((c) => c.role === 'measure');
    const variables: ClusterSummary['variables'] = [];
    for (const field of item.variables) {
        const column = measures.find((c) => c.field === field);
        if (column) variables.push({ column: column.name, caption: caption(column.name) });
        else warnings.push(`Clusters: ${field} is not a measure in the view`);
    }
    if (variables.length === 0) {
        warnings.push('Clusters need a measure in the view');
        return { input, summary: null, warnings };
    }

    // Marks once each, in row order
    const marks = new Set<number>();
    for (const pane of input.layout.panes) for (const mark of pane.marks) marks.add(mark);
    const used: number[] = [];
    const points: number[][] = [];
    let excluded = 0;
    for (const mark of [...marks].sort((a, b) => a - b)) {
        const row = input.rows[mark];
        if (row[TOTAL_COLUMN]) continue;
        const point = variables.map((v) => row[v.column]);
        if (point.every((v) => typeof v === 'number' && Number.isFinite(v))) {
            used.push(mark);
            points.push(point as number[]);
        } else excluded++;
    }
    const n = points.length;
    const wanted = item.clusters;
    if (n < 3 || (wanted !== 'auto' && wanted > n)) {
        warnings.push(
            wanted !== 'auto' && n >= 3
                ? `Clusters: ${wanted} clusters need at least ${wanted} marks; the view has ${n}`
                : `Clusters need at least 3 marks with values; the view has ${n}`,
        );
        return { input, summary: null, warnings };
    }

    const z = standardise(points).points;
    let result: KMeansResult;
    let scores: ClusterSummary['scores'] = [];
    if (wanted === 'auto') {
        const choice = autoKMeans(z);
        result = choice.best;
        scores = choice.scores;
    } else result = kMeans(z, wanted);

    // Clusters are numbered in the order their first mark comes, so labels are stable
    const order: number[] = [];
    for (const label of result.labels) if (!order.includes(label)) order.push(label);
    const rename = new Map(order.map((label, i) => [label, i]));
    const labelOf = new Map<number, string>();
    used.forEach((mark, i) => labelOf.set(mark, clusterLabel(rename.get(result.labels[i])!)));

    const clusters = order.map((label, i) => {
        const members = points.filter((_, p) => result.labels[p] === label);
        return {
            label: clusterLabel(i),
            size: members.length,
            centre: variables.map(
                (_, j) => members.reduce((total, p) => total + p[j], 0) / members.length,
            ),
        };
    });
    const total = totalSumOfSquares(z);

    const rows: Row[] = input.rows.map((row, index) =>
        row[TOTAL_COLUMN] ? row : { ...row, [CLUSTER_COLUMN]: labelOf.get(index) ?? null },
    );
    const previous = encoding.color?.field;
    const tooltip = [...(encoding.tooltip ?? [])];
    if (previous && !tooltip.includes(previous)) tooltip.push(previous);
    return {
        input: {
            ...input,
            rows,
            encoding: {
                ...encoding,
                color: {
                    field: CLUSTER_COLUMN,
                    type: 'discrete',
                    domain: clusters.map((c) => c.label),
                },
                tooltip,
                fields: { ...encoding.fields, [CLUSTER_COLUMN]: { label: CLUSTER_CAPTION } },
            },
        },
        summary: {
            item,
            k: result.k,
            auto: wanted === 'auto',
            scores,
            variables,
            clusters,
            between: total - result.within,
            within: result.within,
            total,
            excluded,
        },
        warnings,
    };
}
