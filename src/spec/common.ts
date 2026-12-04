// Building blocks shared by every part of the spec: ids, values, data types,
// aggregations and date options.
import * as z from 'zod';

// Ids are stable strings, never display names. Renaming a field or sheet never changes its id.
export const idSchema = z.string().min(1).meta({ id: 'Id' });
export type Id = z.infer<typeof idSchema>;
export type FieldId = Id;

// One cell value. Dates and datetimes are ISO strings ("2024-02-29", "2024-02-29T13:05:00").
export const scalarSchema = z
    .union([z.string(), z.number(), z.boolean(), z.null()])
    .meta({ id: 'Scalar' });
export type Scalar = z.infer<typeof scalarSchema>;

// A value that comes from a parameter instead of being typed in (Top N, bin size, anchors, ...)
export const parameterRefSchema = z
    .strictObject({ parameter: idSchema })
    .meta({ id: 'ParameterRef' });
export type ParameterRef = z.infer<typeof parameterRefSchema>;

export const dataTypeSchema = z
    .enum(['string', 'integer', 'float', 'boolean', 'date', 'datetime'])
    .meta({ id: 'DataType' });
export type DataType = z.infer<typeof dataTypeSchema>;

export const roleSchema = z.enum(['dimension', 'measure']).meta({ id: 'Role' });
export type Role = z.infer<typeof roleSchema>;

// Discrete draws headers (blue), continuous draws an axis (green)
export const kindSchema = z.enum(['discrete', 'continuous']).meta({ id: 'Kind' });
export type Kind = z.infer<typeof kindSchema>;

// 'agg' means "the calculation already aggregates", like SUM([Profit]) / SUM([Sales]).
// It is the only valid aggregation for such a calc.
export const aggregationSchema = z
    .enum([
        'sum',
        'avg',
        'median',
        'count',
        'countd',
        'min',
        'max',
        'attr',
        'stdev',
        'stdevp',
        'var',
        'varp',
        'agg',
    ])
    .meta({ id: 'Aggregation' });
export type Aggregation = z.infer<typeof aggregationSchema>;

// Date parts are discrete labels where January 2023 and January 2024 fall together.
// Truncations are actual moments in time (each month of each year).
export const datePartSchema = z
    .enum(['year', 'quarter', 'month', 'week', 'weekday', 'day', 'hour', 'minute', 'second'])
    .meta({ id: 'DatePart' });
export type DatePart = z.infer<typeof datePartSchema>;

export const dateTruncSchema = z
    .enum(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'])
    .meta({ id: 'DateTrunc' });
export type DateTrunc = z.infer<typeof dateTruncSchema>;

// How a date field is used by a pill, filter or table calc.
// 'part' = DATEPART (default discrete), 'trunc' = DATETRUNC (default continuous),
// 'exact' = the raw value.
export const dateOptionSchema = z
    .discriminatedUnion('mode', [
        z.strictObject({ mode: z.literal('part'), part: datePartSchema }),
        z.strictObject({ mode: z.literal('trunc'), level: dateTruncSchema }),
        z.strictObject({ mode: z.literal('exact') }),
    ])
    .meta({ id: 'DateOption' });
export type DateOption = z.infer<typeof dateOptionSchema>;

// A dimension "by value": a field plus how its dates are cut. Used where a reference must
// survive pills being moved or re-added, like table calc addressing and action filters.
export const dimRefSchema = z
    .strictObject({ field: idSchema, date: dateOptionSchema.optional() })
    .meta({ id: 'DimRef' });
export type DimRef = z.infer<typeof dimRefSchema>;

export const comparisonSchema = z
    .enum(['=', '<>', '<', '<=', '>', '>='])
    .meta({ id: 'Comparison' });
export type Comparison = z.infer<typeof comparisonSchema>;

// "SUM(Sales) > 1000": compare an aggregate per member against a value.
export const compareConditionSchema = z
    .strictObject({
        kind: z.literal('compare'),
        by: idSchema,
        aggregation: aggregationSchema,
        op: comparisonSchema,
        value: z.union([z.number(), parameterRefSchema]),
    })
    .meta({ id: 'CompareCondition' });
export type CompareCondition = z.infer<typeof compareConditionSchema>;

// A boolean calc formula, written in our calc language (parsed by src/calc, never pasted into SQL)
export const formulaConditionSchema = z
    .strictObject({ kind: z.literal('formula'), formula: z.string() })
    .meta({ id: 'FormulaCondition' });
export type FormulaCondition = z.infer<typeof formulaConditionSchema>;

// "Top 10 by SUM(Sales)". N can be a parameter.
export const topNSchema = z
    .strictObject({
        direction: z.enum(['top', 'bottom']),
        n: z.union([z.number().int().positive(), parameterRefSchema]),
        by: idSchema,
        aggregation: aggregationSchema,
    })
    .meta({ id: 'TopN' });
export type TopN = z.infer<typeof topNSchema>;
