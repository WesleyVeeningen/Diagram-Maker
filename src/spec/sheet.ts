// Worksheets: shelves of pills, the Marks card, sorting, totals and options.
// The table algebra is never stored. src/compiler derives it from the ordered shelves.
import * as z from 'zod';
import {
    aggregationSchema,
    dateOptionSchema,
    idSchema,
    kindSchema,
    roleSchema,
    scalarSchema,
} from './common.ts';
import { analyticsItemSchema } from './analytics.ts';
import { filterSchema } from './filters.ts';
import { tableCalcSchema } from './tableCalc.ts';

const directionSchema = z.enum(['asc', 'desc']);

// How a dimension pill orders its members
export const sortSchema = z
    .discriminatedUnion('by', [
        z.strictObject({ by: z.literal('dataSource') }),
        z.strictObject({ by: z.literal('alphabetic'), direction: directionSchema }),
        // By an aggregate over the whole view
        z.strictObject({
            by: z.literal('field'),
            field: idSchema,
            aggregation: aggregationSchema,
            direction: directionSchema,
        }),
        // By an aggregate, separately inside each outer header
        z.strictObject({
            by: z.literal('nested'),
            field: idSchema,
            aggregation: aggregationSchema,
            direction: directionSchema,
        }),
        z.strictObject({ by: z.literal('manual'), values: z.array(scalarSchema) }),
    ])
    .meta({ id: 'Sort' });
export type Sort = z.infer<typeof sortSchema>;

// A field placed somewhere on a sheet. Unset role, kind and aggregation fall back to the
// field's defaults (see resolvePill). The id is stable while the pill moves around.
export const pillSchema = z
    .strictObject({
        id: idSchema,
        field: idSchema,
        role: roleSchema.optional(),
        kind: kindSchema.optional(),
        // Only used when the pill acts as a measure
        aggregation: aggregationSchema.optional(),
        // Only for date and datetime fields
        date: dateOptionSchema.optional(),
        tableCalc: tableCalcSchema.optional(),
        sort: sortSchema.optional(),
        // "Hide": members drawn as if absent. Render level only, not a filter.
        hiddenValues: z.array(scalarSchema).optional(),
        // Show a subtotal for each member of this dimension
        subtotals: z.boolean().optional(),
        // A continuous pill that shares one pane with the continuous pill before it on the
        // same shelf, with its axis on the other side (dual axis)
        dualAxis: z.strictObject({ synchronized: z.boolean() }).optional(),
    })
    .meta({ id: 'Pill' });
export type Pill = z.infer<typeof pillSchema>;

export const markTypeSchema = z
    .enum([
        'auto',
        'bar',
        'line',
        'area',
        'square',
        'circle',
        'shape',
        'text',
        'map',
        'pie',
        'gantt',
        'polygon',
    ])
    .meta({ id: 'MarkType' });
export type MarkType = z.infer<typeof markTypeSchema>;

export const encodingsSchema = z
    .strictObject({
        color: pillSchema.optional(),
        size: pillSchema.optional(),
        // Discrete pills only. Shown for the shape mark.
        shape: pillSchema.optional(),
        // Order in which points join. Line and polygon only.
        path: pillSchema.optional(),
        // Slice size. Pie only.
        angle: pillSchema.optional(),
        label: z.array(pillSchema),
        detail: z.array(pillSchema),
        tooltip: z.array(pillSchema),
    })
    .meta({ id: 'Encodings' });
export type Encodings = z.infer<typeof encodingsSchema>;
export type SingleEncoding = 'color' | 'size' | 'shape' | 'path' | 'angle';
export type ListEncoding = 'label' | 'detail' | 'tooltip';
export type EncodingName = SingleEncoding | ListEncoding;

// One Marks card. The first layer has no pillId and is the card for every measure (the
// "All" tab). A layer with pillId is the whole card for that one Rows/Columns measure,
// which is how two dual-axis measures get different mark types.
export const marksLayerSchema = z
    .strictObject({
        id: idSchema,
        pillId: idSchema.optional(),
        markType: markTypeSchema,
        encodings: encodingsSchema,
    })
    .meta({ id: 'MarksLayer' });
export type MarksLayer = z.infer<typeof marksLayerSchema>;

export const totalsSchema = z
    .strictObject({
        // A total for each row, drawn as an extra column
        rowGrandTotals: z.boolean(),
        // A total for each column, drawn as an extra row
        columnGrandTotals: z.boolean(),
        rowGrandTotalsAt: z.enum(['left', 'right']),
        columnGrandTotalsAt: z.enum(['top', 'bottom']),
        // automatic = re-aggregate the underlying rows; the others aggregate the marks
        using: z.enum(['automatic', 'sum', 'avg', 'min', 'max']),
    })
    .meta({ id: 'Totals' });
export type Totals = z.infer<typeof totalsSchema>;

export const sheetOptionsSchema = z
    .strictObject({
        // Pad missing combinations of discrete row/column members (cross instead of nest)
        showEmptyRows: z.boolean(),
        showEmptyColumns: z.boolean(),
        // auto = stack bars and areas, not the rest
        stack: z.enum(['auto', 'on', 'off']),
        // Off = one mark per row, no aggregation
        aggregateMeasures: z.boolean(),
    })
    .meta({ id: 'SheetOptions' });
export type SheetOptions = z.infer<typeof sheetOptionsSchema>;

export const sheetSchema = z
    .strictObject({
        id: idSchema,
        name: z.string().min(1),
        dataSourceId: idSchema,
        // Ordered left to right, outer to inner
        columns: z.array(pillSchema),
        rows: z.array(pillSchema),
        pages: z.array(pillSchema),
        filters: z.array(filterSchema),
        // The measures that make up Measure Values, in order
        measureValues: z.array(pillSchema),
        layers: z.array(marksLayerSchema).min(1),
        options: sheetOptionsSchema,
        totals: totalsSchema,
        analytics: z.array(analyticsItemSchema),
    })
    .meta({ id: 'Sheet' });
export type Sheet = z.infer<typeof sheetSchema>;
export type ShelfName = 'columns' | 'rows' | 'pages' | 'measureValues';
