// Data sources and their fields. See docs/recon/data-and-fields.md §4 and §6.
import * as z from 'zod';
import {
    aggregationSchema,
    compareConditionSchema,
    dataTypeSchema,
    formulaConditionSchema,
    idSchema,
    kindSchema,
    parameterRefSchema,
    roleSchema,
    scalarSchema,
    topNSchema,
} from './common.ts';
import { sourceFilterSchema } from './filters.ts';

export const geoRoleSchema = z
    .enum(['country', 'state', 'county', 'city', 'postcode', 'latitude', 'longitude'])
    .meta({ id: 'GeoRole' });
export type GeoRole = z.infer<typeof geoRoleSchema>;

// The four separate properties of a field. Strings and booleans can only be discrete
// (checked by validate(), not the schema).
const fieldBase = {
    id: idSchema,
    name: z.string().min(1),
    dataType: dataTypeSchema,
    role: roleSchema,
    kind: kindSchema,
    defaultAggregation: aggregationSchema,
    geoRole: geoRoleSchema.optional(),
    hidden: z.boolean().optional(),
    // Display names for values, keyed by the value as text
    aliases: z.record(z.string(), z.string()).optional(),
    // d3-format specifier for numbers, like "$,.2f"
    format: z.string().optional(),
    description: z.string().optional(),
};

// A column of the loaded table. `table` is unused in v1 (one table per data source) and
// will point at a logical table once relationships exist.
export const columnFieldSchema = z
    .strictObject({
        ...fieldBase,
        source: z.literal('column'),
        column: z.string().min(1),
        table: idSchema.optional(),
    })
    .meta({ id: 'ColumnField' });

// A calculated field. Only the formula text is stored; the AST is derived by src/calc.
// dataType, role and kind are what the calc checker found when the formula was saved.
export const calcFieldSchema = z
    .strictObject({ ...fieldBase, source: z.literal('calc'), formula: z.string() })
    .meta({ id: 'CalcField' });

// Static mapping from members to group labels (compiles to CASE). Members that aren't in a
// group keep their own value, or go to "Other" when includeOther is on.
export const groupFieldSchema = z
    .strictObject({
        ...fieldBase,
        source: z.literal('group'),
        of: idSchema,
        groups: z.array(z.strictObject({ label: z.string(), members: z.array(scalarSchema) })),
        includeOther: z.boolean(),
    })
    .meta({ id: 'GroupField' });

// Equal-width buckets of a numeric field: FLOOR(x / size) * size
export const binFieldSchema = z
    .strictObject({
        ...fieldBase,
        source: z.literal('bin'),
        of: idSchema,
        size: z.union([z.number().positive(), parameterRefSchema]),
    })
    .meta({ id: 'BinField' });

export const setDefinitionSchema = z
    .discriminatedUnion('kind', [
        // Hand-picked members
        z.strictObject({ kind: z.literal('fixed'), members: z.array(scalarSchema) }),
        // Members where an aggregate condition holds
        z.strictObject({
            kind: z.literal('condition'),
            condition: z.discriminatedUnion('kind', [
                compareConditionSchema,
                formulaConditionSchema,
            ]),
        }),
        // Top or bottom N members by an aggregate
        topNSchema.extend({ kind: z.literal('topN') }),
        // Two sets on the same field combined
        z.strictObject({
            kind: z.literal('combined'),
            left: idSchema,
            right: idSchema,
            op: z.enum(['union', 'intersect', 'leftExcept', 'rightExcept']),
        }),
    ])
    .meta({ id: 'SetDefinition' });
export type SetDefinition = z.infer<typeof setDefinitionSchema>;

// A subset of one dimension's members. In the view it is a boolean In/Out dimension.
export const setFieldSchema = z
    .strictObject({
        ...fieldBase,
        source: z.literal('set'),
        of: idSchema,
        definition: setDefinitionSchema,
    })
    .meta({ id: 'SetField' });

export const fieldSchema = z
    .discriminatedUnion('source', [
        columnFieldSchema,
        calcFieldSchema,
        groupFieldSchema,
        binFieldSchema,
        setFieldSchema,
    ])
    .meta({ id: 'Field' });
export type Field = z.infer<typeof fieldSchema>;
export type ColumnField = z.infer<typeof columnFieldSchema>;
export type CalcField = z.infer<typeof calcFieldSchema>;
export type GroupField = z.infer<typeof groupFieldSchema>;
export type BinField = z.infer<typeof binFieldSchema>;
export type SetField = z.infer<typeof setFieldSchema>;

// Drill path, top level first. A field belongs to at most one hierarchy.
export const hierarchySchema = z
    .strictObject({ id: idSchema, name: z.string().min(1), levels: z.array(idSchema).min(2) })
    .meta({ id: 'Hierarchy' });
export type Hierarchy = z.infer<typeof hierarchySchema>;

// Cleaning steps on the raw table. They never change the file itself.
// A type change is not a transform: it is the field's dataType.
export const transformSchema = z
    .discriminatedUnion('kind', [
        // Columns -> rows: the picked columns become a names column and a values column
        z.strictObject({
            kind: z.literal('pivot'),
            columns: z.array(z.string()).min(2),
            namesColumn: z.string().min(1),
            valuesColumn: z.string().min(1),
        }),
        // One text column -> several columns at a separator
        z.strictObject({
            kind: z.literal('split'),
            column: z.string().min(1),
            separator: z.string().min(1),
            keep: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.literal('all') }),
                z.strictObject({ mode: z.literal('first'), count: z.number().int().positive() }),
                z.strictObject({ mode: z.literal('last'), count: z.number().int().positive() }),
            ]),
            into: z.array(z.string().min(1)).min(1),
        }),
    ])
    .meta({ id: 'Transform' });
export type Transform = z.infer<typeof transformSchema>;

export const connectionSchema = z
    .discriminatedUnion('kind', [
        // A file loaded in the browser. embedded = its data travels inside a .dmwx
        z.strictObject({
            kind: z.literal('file'),
            fileName: z.string().min(1),
            format: z.enum(['csv', 'parquet', 'json']),
            embedded: z.boolean(),
        }),
        // A database through the small server (#32, stretch)
        z.strictObject({
            kind: z.literal('server'),
            server: z.string().min(1),
            database: z.string().min(1),
            table: z.string().min(1),
            mode: z.enum(['live', 'extract']),
        }),
    ])
    .meta({ id: 'Connection' });
export type Connection = z.infer<typeof connectionSchema>;

export const dataSourceSchema = z
    .strictObject({
        id: idSchema,
        name: z.string().min(1),
        connection: connectionSchema,
        // Step 1: applied when the table is loaded. Changing them means reloading.
        extractFilters: z.array(sourceFilterSchema),
        // Step 2: applied to every sheet on this data source
        dataSourceFilters: z.array(sourceFilterSchema),
        transforms: z.array(transformSchema),
        // Columns, calcs, groups, bins and sets share one namespace
        fields: z.array(fieldSchema),
        hierarchies: z.array(hierarchySchema),
        // First day of the week for week parts, truncations and relative date filters
        weekStart: z.enum(['sunday', 'monday']),
    })
    .meta({ id: 'DataSource' });
export type DataSource = z.infer<typeof dataSourceSchema>;
