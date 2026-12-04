// Analytics pane items: reference lines, bands, distributions, box plots, trend lines,
// forecasts and clusters. See docs/recon/filters-analytics.md §4.
import * as z from 'zod';
import { aggregationSchema, idSchema } from './common.ts';

// Table = one per axis, pane = one per pane, cell = one per cell
const scopeSchema = z.enum(['table', 'pane', 'cell']);

// Where a line's value comes from
export const analyticsValueSchema = z
    .discriminatedUnion('source', [
        z.strictObject({ source: z.literal('constant'), value: z.number() }),
        z.strictObject({ source: z.literal('parameter'), parameter: idSchema }),
        z.strictObject({
            source: z.literal('measure'),
            field: idSchema,
            aggregation: aggregationSchema,
            computation: z.enum(['total', 'sum', 'min', 'max', 'avg', 'median']),
        }),
    ])
    .meta({ id: 'AnalyticsValue' });
export type AnalyticsValue = z.infer<typeof analyticsValueSchema>;

const labelSchema = z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('none') }),
    z.strictObject({ mode: z.literal('value') }),
    z.strictObject({ mode: z.literal('computation') }),
    // Text with <Value> and <Computation> tokens
    z.strictObject({ mode: z.literal('custom'), text: z.string() }),
]);

// Every item drawn against an axis names the continuous pill that owns that axis
const onAxis = { id: idSchema, scope: scopeSchema, axisPillId: idSchema };

export const analyticsItemSchema = z
    .discriminatedUnion('kind', [
        z.strictObject({
            kind: z.literal('referenceLine'),
            ...onAxis,
            value: analyticsValueSchema,
            label: labelSchema,
            // Confidence interval around an average or median, like 0.95
            confidence: z.number().gt(0).lt(1).optional(),
        }),
        z.strictObject({
            kind: z.literal('referenceBand'),
            ...onAxis,
            from: analyticsValueSchema,
            to: analyticsValueSchema,
            label: labelSchema,
        }),
        z.strictObject({
            kind: z.literal('distributionBand'),
            ...onAxis,
            distribution: z.discriminatedUnion('type', [
                z.strictObject({
                    type: z.literal('percentages'),
                    values: z.array(z.number()).min(1),
                    of: analyticsValueSchema,
                }),
                z.strictObject({
                    type: z.literal('percentiles'),
                    values: z.array(z.number().min(0).max(100)).min(1),
                }),
                z.strictObject({
                    type: z.literal('quantiles'),
                    tiles: z.number().int().min(3).max(10),
                }),
                z.strictObject({
                    type: z.literal('stdDev'),
                    factors: z.array(z.number()).min(1),
                    sample: z.boolean(),
                }),
            ]),
            symmetric: z.boolean(),
            label: labelSchema,
        }),
        z.strictObject({
            kind: z.literal('boxPlot'),
            ...onAxis,
            whiskers: z.enum(['iqr', 'extent']),
            hideUnderlyingMarks: z.boolean(),
        }),
        z.strictObject({
            kind: z.literal('trendLine'),
            id: idSchema,
            model: z.discriminatedUnion('type', [
                z.strictObject({ type: z.enum(['linear', 'logarithmic', 'exponential', 'power']) }),
                z.strictObject({
                    type: z.literal('polynomial'),
                    degree: z.number().int().min(2).max(8),
                }),
            ]),
            perColor: z.boolean(),
            confidenceBands: z.boolean(),
            forceZeroIntercept: z.boolean(),
        }),
        // Stretch (#34)
        z.strictObject({
            kind: z.literal('forecast'),
            id: idSchema,
            length: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.literal('auto') }),
                z.strictObject({ mode: z.literal('exact'), periods: z.number().int().positive() }),
                z.strictObject({ mode: z.literal('until'), date: z.string() }),
            ]),
            model: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.enum(['auto', 'autoNoSeason']) }),
                z.strictObject({
                    mode: z.literal('custom'),
                    trend: z.enum(['none', 'additive', 'multiplicative']),
                    season: z.enum(['none', 'additive', 'multiplicative']),
                }),
            ]),
            ignoreLast: z.number().int().min(0),
            fillMissingWithZero: z.boolean(),
            // null = no prediction interval
            predictionInterval: z.union([
                z.literal(0.9),
                z.literal(0.95),
                z.literal(0.99),
                z.null(),
            ]),
        }),
        // Stretch (#34). The result is a generated Clusters dimension on Color.
        z.strictObject({
            kind: z.literal('cluster'),
            id: idSchema,
            clusters: z.union([z.literal('auto'), z.number().int().min(2)]),
            variables: z.array(idSchema).min(1),
        }),
    ])
    .meta({ id: 'AnalyticsItem' });
export type AnalyticsItem = z.infer<typeof analyticsItemSchema>;
