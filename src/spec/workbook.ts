// The workbook: the root of a .dmw file and the only persistent state of the app.
// It holds everything a user did that should survive save, undo and share, and nothing
// else: no query results, selection, hover, scroll position or undo history.
import * as z from 'zod';
import { aggregationSchema, idSchema, scalarSchema } from './common.ts';
import { dashboardSchema } from './dashboard.ts';
import { dataSourceSchema } from './dataSource.ts';
import { sheetSchema } from './sheet.ts';
import { storySchema } from './story.ts';

// Bump on every change that makes an older file invalid, and add a migration for it
export const CURRENT_VERSION = 1;

// A workbook-wide, single-valued variable the user controls. Not tied to a data source.
export const parameterSchema = z
    .strictObject({
        id: idSchema,
        name: z.string().min(1),
        dataType: z.enum(['string', 'integer', 'float', 'boolean', 'date', 'datetime']),
        // Current value
        value: scalarSchema,
        allowed: z.discriminatedUnion('kind', [
            z.strictObject({ kind: z.literal('all') }),
            z.strictObject({
                kind: z.literal('list'),
                values: z
                    .array(z.strictObject({ value: scalarSchema, alias: z.string().optional() }))
                    .min(1),
            }),
            // Numbers and dates. Dates are ISO strings.
            z.strictObject({
                kind: z.literal('range'),
                min: z.union([z.number(), z.string()]).optional(),
                max: z.union([z.number(), z.string()]).optional(),
                step: z.number().positive().optional(),
            }),
        ]),
        // "Value when workbook opens": take it from a field's aggregate instead of `value`
        onOpen: z
            .strictObject({
                dataSourceId: idSchema,
                field: idSchema,
                aggregation: aggregationSchema,
            })
            .optional(),
        format: z.string().optional(),
    })
    .meta({ id: 'Parameter' });
export type Parameter = z.infer<typeof parameterSchema>;

export const workbookSchema = z
    .strictObject({
        version: z.literal(CURRENT_VERSION),
        dataSources: z.array(dataSourceSchema),
        parameters: z.array(parameterSchema),
        sheets: z.array(sheetSchema),
        dashboards: z.array(dashboardSchema),
        // Stories (#33). Left out when there are none, so files without stories look as
        // they did before stories existed.
        stories: z.array(storySchema).optional(),
        // Tab order of sheets, dashboards and stories
        order: z.array(idSchema),
    })
    .meta({
        id: 'Workbook',
        title: 'Diagram Maker workbook',
        description: 'The worksheet spec: the shared JSON contract stored in .dmw files.',
    });
export type Workbook = z.infer<typeof workbookSchema>;
