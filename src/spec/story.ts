// Stories: a sequence of story points, each one a sheet or dashboard with a caption and the
// view state laid over it (docs/recon/dashboards-sharing.md §3). A story is a tab like a
// sheet or dashboard: its id is in `order`. The editor and player live in src/stories.
import * as z from 'zod';
import {
    dataTypeSchema,
    dateOptionSchema,
    datePartSchema,
    idSchema,
    scalarSchema,
} from './common.ts';
import { dashboardSizeSchema } from './dashboard.ts';
import { setDefinitionSchema } from './dataSource.ts';
import { filterSchema } from './filters.ts';

// What the navigator above the canvas shows for each point
export const navigatorStyles = ['captions', 'numbers', 'dots', 'arrows'] as const;
export type NavigatorStyle = (typeof navigatorStyles)[number];

// The filters of one sheet, as a patch over that sheet's own filters: filters it changed or
// added (by id) and filters it took away. A filter the point doesn't touch follows the sheet.
export const filterPatchSchema = z
    .strictObject({
        set: z.array(filterSchema),
        removed: z.array(idSchema),
    })
    .meta({ id: 'FilterPatch' });
export type FilterPatch = z.infer<typeof filterPatchSchema>;

// A highlight action's match, as src/dashboard/actions keeps it (HighlightMatch)
export const highlightMatchSchema = z
    .strictObject({
        fields: z.array(
            z.strictObject({
                field: idSchema,
                date: dateOptionSchema.optional(),
                dataType: dataTypeSchema,
            }),
        ),
        tuples: z.array(z.array(scalarSchema)),
        part: datePartSchema.optional(),
    })
    .meta({ id: 'HighlightMatch' });

// The view state a point lays over the workbook. Only what differs from the workbook is
// kept, so editing a sheet still changes every point that shows it.
export const pointStateSchema = z
    .strictObject({
        // Per sheet id
        filters: z.record(idSchema, filterPatchSchema),
        // Per parameter id: the value while this point shows
        parameters: z.record(idSchema, scalarSchema),
        // Per target sheet id: the highlight actions that are on
        highlights: z.record(idSchema, z.array(highlightMatchSchema)),
        // Per data source id, then set field id: the members a set action picked
        sets: z.record(idSchema, z.record(idSchema, setDefinitionSchema)),
    })
    .meta({ id: 'PointState' });
export type PointState = z.infer<typeof pointStateSchema>;

export const storyPointSchema = z
    .strictObject({
        id: idSchema,
        // The sheet or dashboard it shows. A story never shows another story.
        target: idSchema,
        caption: z.string(),
        state: pointStateSchema,
    })
    .meta({ id: 'StoryPoint' });
export type StoryPoint = z.infer<typeof storyPointSchema>;

export const storySchema = z
    .strictObject({
        id: idSchema,
        name: z.string().min(1),
        // The story's name as a title above the navigator
        showTitle: z.boolean(),
        // Like a dashboard's; a dashboard inside a point is fitted into it
        size: dashboardSizeSchema,
        navigator: z.enum(navigatorStyles),
        points: z.array(storyPointSchema),
    })
    .meta({ id: 'Story' });
export type Story = z.infer<typeof storySchema>;
