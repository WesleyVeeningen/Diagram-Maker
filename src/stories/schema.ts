// The story types: a story is a sequence of story points, each one a sheet or dashboard with
// a caption and the view state laid over it (docs/recon/dashboards-sharing.md §3).
//
// These belong in src/spec (`Workbook.stories`, with story ids in `order`), as
// docs/architecture.md §3 sketches. Until the spec has them they live here, and
// src/workbook reads and writes them next to the spec in the same file, in that same shape.
// Pure: imports nothing but src/spec and zod, so src/workbook may import it.
import * as z from 'zod';
import {
    dashboardSizeSchema,
    dataTypeSchema,
    dateOptionSchema,
    datePartSchema,
    filterSchema,
    idSchema,
    scalarSchema,
    setDefinitionSchema,
} from '../spec/index.ts';

// What the navigator above the canvas shows for each point
export const navigatorStyles = ['captions', 'numbers', 'dots', 'arrows'] as const;
export type NavigatorStyle = (typeof navigatorStyles)[number];

// The filters of one sheet, as a patch over that sheet's own filters: filters it changed or
// added (by id) and filters it took away. A filter the point doesn't touch follows the sheet.
export const filterPatchSchema = z.strictObject({
    set: z.array(filterSchema),
    removed: z.array(idSchema),
});
export type FilterPatch = z.infer<typeof filterPatchSchema>;

// A highlight action's match, as src/dashboard/actions keeps it (HighlightMatch)
export const highlightMatchSchema = z.strictObject({
    fields: z.array(
        z.strictObject({
            field: idSchema,
            date: dateOptionSchema.optional(),
            dataType: dataTypeSchema,
        }),
    ),
    tuples: z.array(z.array(scalarSchema)),
    part: datePartSchema.optional(),
});

// The view state a point lays over the workbook. Only what differs from the workbook is
// kept, so editing a sheet still changes every point that shows it.
export const pointStateSchema = z.strictObject({
    // Per sheet id
    filters: z.record(idSchema, filterPatchSchema),
    // Per parameter id: the value while this point shows
    parameters: z.record(idSchema, scalarSchema),
    // Per target sheet id: the highlight actions that are on
    highlights: z.record(idSchema, z.array(highlightMatchSchema)),
    // Per data source id, then set field id: the members a set action picked
    sets: z.record(idSchema, z.record(idSchema, setDefinitionSchema)),
});
export type PointState = z.infer<typeof pointStateSchema>;

export const storyPointSchema = z.strictObject({
    id: idSchema,
    // The sheet or dashboard it shows. A story never shows another story.
    target: idSchema,
    caption: z.string(),
    state: pointStateSchema,
});
export type StoryPoint = z.infer<typeof storyPointSchema>;

export const storySchema = z.strictObject({
    id: idSchema,
    name: z.string().min(1),
    // The story's name as a title above the navigator
    showTitle: z.boolean(),
    // Like a dashboard's; a dashboard inside a point is fitted into it
    size: dashboardSizeSchema,
    navigator: z.enum(navigatorStyles),
    points: z.array(storyPointSchema),
});
export type Story = z.infer<typeof storySchema>;

export const storiesSchema = z.array(storySchema);
