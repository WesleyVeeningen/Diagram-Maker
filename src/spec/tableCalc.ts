// Table calculations: quick table calcs and their "compute using" (addressing).
// See docs/recon/calculations.md §3.
import * as z from 'zod';
import { aggregationSchema, dimRefSchema, idSchema } from './common.ts';

const directionSchema = z.enum(['asc', 'desc']);
const relativeToSchema = z.enum(['previous', 'next', 'first', 'last']);

// The quick table calcs from the pill menu
export const quickTableCalcSchema = z
    .discriminatedUnion('type', [
        z.strictObject({
            type: z.literal('runningTotal'),
            aggregation: z.enum(['sum', 'avg', 'min', 'max']),
        }),
        z.strictObject({ type: z.literal('difference'), relativeTo: relativeToSchema }),
        z.strictObject({ type: z.literal('percentDifference'), relativeTo: relativeToSchema }),
        z.strictObject({ type: z.literal('percentOfTotal') }),
        z.strictObject({
            type: z.literal('rank'),
            direction: directionSchema,
            variant: z.enum(['competition', 'modified', 'dense', 'unique']),
        }),
        z.strictObject({ type: z.literal('percentile'), direction: directionSchema }),
        z.strictObject({
            type: z.literal('movingCalc'),
            aggregation: z.enum(['sum', 'avg', 'min', 'max']),
            previous: z.number().int().min(0),
            next: z.number().int().min(0),
            includeCurrent: z.boolean(),
        }),
    ])
    .meta({ id: 'QuickTableCalc' });
export type QuickTableCalc = z.infer<typeof quickTableCalcSchema>;

// Table/Pane/Cell shorthands follow the shelves: they are resolved against the current
// layout when the sheet compiles, so moving a pill changes what they address.
export const layoutAddressingSchema = z.enum([
    'tableAcross',
    'tableDown',
    'tableAcrossThenDown',
    'tableDownThenAcross',
    'paneAcross',
    'paneDown',
    'paneAcrossThenDown',
    'paneDownThenAcross',
    'cell',
]);
export type LayoutAddressing = z.infer<typeof layoutAddressingSchema>;

// "Compute using". Specific Dimensions is stored by value (field + date option), so it
// survives rearranging the shelves. Every view dimension not in `fields` partitions.
export const addressingSchema = z
    .discriminatedUnion('using', [
        z.strictObject({ using: layoutAddressingSchema }),
        z.strictObject({
            using: z.literal('specific'),
            fields: z.array(dimRefSchema),
            atLevel: dimRefSchema.optional(),
            restartEvery: dimRefSchema.optional(),
            sort: z
                .strictObject({
                    field: idSchema,
                    aggregation: aggregationSchema,
                    direction: directionSchema,
                })
                .optional(),
        }),
    ])
    .meta({ id: 'Addressing' });
export type Addressing = z.infer<typeof addressingSchema>;

// A table calc on a pill. Without `quick`, the pill's field is itself a calculated field that
// uses table calc functions (RUNNING_SUM, WINDOW_AVG, ...) and this only says how to address it.
// `nested` holds the addressing of table calc fields referenced inside that formula.
export const tableCalcSchema = z
    .strictObject({
        quick: quickTableCalcSchema.optional(),
        compute: addressingSchema,
        nested: z.record(idSchema, addressingSchema).optional(),
    })
    .meta({ id: 'TableCalc' });
export type TableCalc = z.infer<typeof tableCalcSchema>;
