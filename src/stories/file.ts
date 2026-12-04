// Stories in a workbook file. A .dmw (and the workbook.json inside a .dmwx) keeps them the
// way the spec will once it has them: a top-level `stories` list, with their ids in `order`.
// Saving needs nothing special: they ride on the workbook object (model.ts). Opening takes
// them off before the spec's strict schema and validate() see the file, then puts them back.
//
// Pure, and imports only src/spec and this folder's schema, so src/workbook can use it.
import type { Diagnostic, Id, Workbook } from '../spec/index.ts';
import { storySchema, type Story } from './schema.ts';

export interface SplitStories {
    // The file without its stories, for migrate() and validate()
    spec: unknown;
    // Whatever was under `stories`, still unchecked
    stories?: unknown;
    // The tab order as the file has it, stories included
    order?: Id[];
}

// Takes the stories out of a parsed file. A file without them comes back as it is.
export function splitStories(raw: unknown): SplitStories {
    if (typeof raw !== 'object' || raw === null || !('stories' in raw)) return { spec: raw };
    const { stories, ...spec } = raw as Record<string, unknown>;
    // A story id that is also a sheet's or dashboard's stays: that tab is the spec's
    const tabs = new Set([...idsOf(spec.sheets), ...idsOf(spec.dashboards)]);
    const storyIds = new Set(idsOf(stories).filter((id) => !tabs.has(id)));
    const order = Array.isArray(spec.order) ? spec.order.filter(isString) : undefined;
    if (order) spec.order = order.filter((id) => !storyIds.has(id));
    return { spec, stories, order };
}

function idsOf(list: unknown): string[] {
    if (!Array.isArray(list)) return [];
    return list.map((item) => (item as { id?: unknown } | null)?.id).filter(isString);
}

function isString(value: unknown): value is string {
    return typeof value === 'string';
}

// Puts checked stories back on the opened workbook, in their place in the tab order. Each
// story is checked on its own: one that doesn't match the schema is dropped with a warning,
// and the other stories and the rest of the workbook still open.
export function joinStories(
    workbook: Workbook,
    split: SplitStories,
): { workbook: Workbook; diagnostics: Diagnostic[] } {
    if (split.stories === undefined) return { workbook, diagnostics: [] };
    if (!Array.isArray(split.stories)) {
        return {
            workbook,
            diagnostics: [
                {
                    severity: 'warning',
                    message: 'The stories in this file can’t be read, so they were left out',
                    path: ['stories'],
                },
            ],
        };
    }

    const diagnostics: Diagnostic[] = [];
    const taken = new Set(workbook.order);
    const stories: Story[] = [];
    split.stories.forEach((raw: unknown, index) => {
        const parsed = storySchema.safeParse(raw);
        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            const where = issue.path.filter((p) => typeof p !== 'symbol');
            diagnostics.push({
                severity: 'warning',
                message: `Story ${index + 1} in this file can’t be read, so it was left out (${issue.message} at ${['stories', index, ...where].join('.')})`,
                path: ['stories', index, ...where],
            });
            return;
        }
        const story = parsed.data;
        if (taken.has(story.id)) {
            diagnostics.push({
                severity: 'warning',
                message: `Story "${story.name}" uses the id "${story.id}" of another tab, so it was left out`,
                path: ['stories', index],
            });
            return;
        }
        // Two points with one id can't both be reached: keep the first
        const seen = new Set<string>();
        const points = story.points.filter((point, at) => {
            if (!seen.has(point.id)) {
                seen.add(point.id);
                return true;
            }
            diagnostics.push({
                severity: 'warning',
                message: `Story point ${at + 1} of "${story.name}" repeats the id "${point.id}", so it was left out`,
                path: ['stories', index, 'points', at],
            });
            return false;
        });
        taken.add(story.id);
        stories.push(points.length === story.points.length ? story : { ...story, points });
        story.points.forEach((point, at) => {
            const known =
                workbook.sheets.some((s) => s.id === point.target) ||
                workbook.dashboards.some((d) => d.id === point.target);
            if (!known) {
                diagnostics.push({
                    severity: 'warning',
                    message: `Story point ${at + 1} of "${story.name}" shows "${point.target}", which isn’t in the workbook`,
                    path: ['stories', index, 'points', at, 'target'],
                });
            }
        });
    });
    if (stories.length === 0) return { workbook, diagnostics };

    // The file's tab order, then anything it left out
    const ids = new Set([...workbook.order, ...stories.map((s) => s.id)]);
    const order = [...new Set(split.order ?? [])].filter((id) => ids.has(id));
    for (const id of ids) if (!order.includes(id)) order.push(id);
    return {
        workbook: { ...workbook, stories, order } as Workbook,
        diagnostics,
    };
}
