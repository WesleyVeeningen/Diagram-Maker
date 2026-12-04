// Filters. The stage decides where a filter runs in the order of operations
// (docs/recon/filters-analytics.md §1). "Add to context" only changes the stage.
import * as z from 'zod';
import {
    aggregationSchema,
    compareConditionSchema,
    dateOptionSchema,
    dateTruncSchema,
    dimRefSchema,
    formulaConditionSchema,
    idSchema,
    parameterRefSchema,
    scalarSchema,
    topNSchema,
} from './common.ts';
import { tableCalcSchema } from './tableCalc.ts';

// Pick from a list. Null is a normal member, so "include null" is just null in `values`.
const listSchema = z.strictObject({
    kind: z.literal('list'),
    values: z.array(scalarSchema),
    exclude: z.boolean(),
});

// Range of values / At least / At most, inclusive on both ends. Dates are ISO strings.
const boundSchema = z.union([z.number(), z.string(), parameterRefSchema]);
const rangeSchema = z.strictObject({
    kind: z.literal('range'),
    min: boundSchema.optional(),
    max: boundSchema.optional(),
    includeNull: z.boolean(),
});

// "Special": keep only null values or only non-null values
const specialSchema = z.strictObject({
    kind: z.literal('special'),
    keep: z.enum(['null', 'nonNull']),
});

// Case-insensitive text match. An empty pattern matches everything.
const wildcardSchema = z.strictObject({
    kind: z.literal('wildcard'),
    mode: z.enum(['contains', 'startsWith', 'endsWith', 'exact']),
    pattern: z.string(),
    exclude: z.boolean(),
});

// Previous / this / next unit, last N, next N, or unit to date. Anchor defaults to today
// (the compiler gets "now" passed in).
const relativeDateSchema = z.strictObject({
    kind: z.literal('relativeDate'),
    unit: dateTruncSchema,
    mode: z.enum(['previous', 'this', 'next', 'lastN', 'nextN', 'toDate']),
    n: z.number().int().positive().optional(),
    anchor: z.union([z.string(), parameterRefSchema]).optional(),
    includeNull: z.boolean(),
});

const topNFilterSchema = topNSchema.extend({ kind: z.literal('topN') });

// Selected marks from a filter action: keep (or drop) these exact combinations of values.
// Filtering each field on its own would wrongly keep the cross product.
// `fields[0]` is the filter's own field.
const tuplesSchema = z.strictObject({
    kind: z.literal('tuples'),
    fields: z.array(dimRefSchema).min(1),
    values: z.array(z.array(scalarSchema)),
    exclude: z.boolean(),
});

// Conditions that work on single rows, so they can run before aggregation
export const rowConditionSchema = z
    .discriminatedUnion('kind', [
        listSchema,
        rangeSchema,
        specialSchema,
        wildcardSchema,
        relativeDateSchema,
        formulaConditionSchema,
    ])
    .meta({ id: 'RowFilterCondition' });
export type RowFilterCondition = z.infer<typeof rowConditionSchema>;

export const filterConditionSchema = z
    .discriminatedUnion('kind', [
        listSchema,
        rangeSchema,
        specialSchema,
        wildcardSchema,
        relativeDateSchema,
        formulaConditionSchema,
        compareConditionSchema,
        topNFilterSchema,
        tuplesSchema,
    ])
    .meta({ id: 'FilterCondition' });
export type FilterCondition = z.infer<typeof filterConditionSchema>;

// Where a sheet filter runs:
// - context (step 3): a dimension filter promoted to context
// - dimension (step 5): row level. Also used for a measure filtered on "All values".
//   A topN or compare condition is computed at step 4 and applied here.
// - measure (step 7): an aggregated measure (HAVING). Needs `aggregation`.
// - tableCalc (step 9): hides marks after table calcs. Never recomputes them.
export const filterStageSchema = z
    .enum(['context', 'dimension', 'measure', 'tableCalc'])
    .meta({ id: 'FilterStage' });
export type FilterStage = z.infer<typeof filterStageSchema>;

export const filterSchema = z
    .strictObject({
        id: idSchema,
        field: idSchema,
        date: dateOptionSchema.optional(),
        stage: filterStageSchema,
        aggregation: aggregationSchema.optional(),
        // A quick table calc that is filtered (stage tableCalc), like a filter on a running total
        tableCalc: tableCalcSchema.optional(),
        condition: filterConditionSchema,
        // Written by a dashboard filter action (#28), not by the user
        origin: z.strictObject({ actionId: idSchema }).optional(),
    })
    .meta({ id: 'Filter' });
export type Filter = z.infer<typeof filterSchema>;

// Extract (step 1) and data source (step 2) filters. Row level only, and the same for
// every sheet on the data source.
export const sourceFilterSchema = z
    .strictObject({
        id: idSchema,
        field: idSchema,
        date: dateOptionSchema.optional(),
        condition: rowConditionSchema,
    })
    .meta({ id: 'SourceFilter' });
export type SourceFilter = z.infer<typeof sourceFilterSchema>;
