// The story model: pure helpers over the workbook, in the style of src/spec/helpers. Every
// story edit is one of these; each returns the very same workbook when nothing changed, so
// the editor adds no undo step for it.
//
// Stories are the workbook's `stories` (src/spec/story.ts), with their ids in `order` next
// to the sheets and dashboards. Spec helpers spread the workbook, so they carry the stories
// along, and an undo snapshot holds them too.
import {
    type FilterPatch,
    type Id,
    type NavigatorStyle,
    nextId,
    removeDashboardItems,
    type PointState,
    type Scalar,
    type Story,
    type StoryPoint,
    type Workbook,
} from '../spec/index.ts';

export function storiesOf(workbook: Workbook): Story[] {
    return workbook.stories ?? [];
}

export function getStory(workbook: Workbook, storyId: Id): Story | undefined {
    return storiesOf(workbook).find((story) => story.id === storyId);
}

export function isStory(workbook: Workbook, id: Id): boolean {
    return getStory(workbook, id) !== undefined;
}

// The workbook with these stories. No stories leaves no `stories` key, so a workbook that
// never had one stays exactly the spec.
export function withStories(workbook: Workbook, stories: Story[]): Workbook {
    const next: Workbook = { ...workbook, stories };
    if (stories.length === 0) delete next.stories;
    return next;
}

// ---------- what a point can show ----------

export interface PointTarget {
    id: Id;
    name: string;
    kind: 'sheet' | 'dashboard';
}

// Sheets and dashboards in tab order. Stories can't hold stories.
export function pointTargets(workbook: Workbook): PointTarget[] {
    const targets: PointTarget[] = [];
    for (const id of workbook.order) {
        const dashboard = workbook.dashboards.find((d) => d.id === id);
        if (dashboard) {
            targets.push({ id, name: dashboard.name, kind: 'dashboard' });
            continue;
        }
        const sheet = workbook.sheets.find((s) => s.id === id);
        if (sheet) targets.push({ id, name: sheet.name, kind: 'sheet' });
    }
    return targets;
}

export function findTarget(workbook: Workbook, id: Id): PointTarget | undefined {
    return pointTargets(workbook).find((target) => target.id === id);
}

// ---------- stories ----------

export interface NewStory {
    id?: Id;
    name?: string;
}

// Ids share the tab order with sheets and dashboards, so they must not clash with them
function tabIds(workbook: Workbook): Id[] {
    return [
        ...workbook.order,
        ...workbook.sheets.map((s) => s.id),
        ...workbook.dashboards.map((d) => d.id),
        ...storiesOf(workbook).map((s) => s.id),
    ];
}

// An empty story at the end of the tab order
export function addStory(workbook: Workbook, options: NewStory = {}): Workbook {
    const taken = tabIds(workbook);
    const id = options.id ?? nextId('story', taken);
    if (taken.includes(id)) throw new Error(`Id "${id}" is already used`);
    const stories = storiesOf(workbook);
    const story: Story = {
        id,
        name: options.name ?? `Story ${stories.length + 1}`,
        showTitle: true,
        size: { mode: 'automatic' },
        navigator: 'captions',
        points: [],
    };
    return { ...withStories(workbook, [...stories, story]), order: [...workbook.order, id] };
}

// Any change to one story. The same story back means no change.
export function updateStory(
    workbook: Workbook,
    storyId: Id,
    update: (story: Story) => Story,
): Workbook {
    const stories = storiesOf(workbook);
    const index = stories.findIndex((s) => s.id === storyId);
    if (index === -1) throw new Error(`Unknown story "${storyId}"`);
    const updated = update(stories[index]);
    if (updated === stories[index]) return workbook;
    return withStories(
        workbook,
        stories.map((s, i) => (i === index ? updated : s)),
    );
}

export function renameStory(workbook: Workbook, storyId: Id, name: string): Workbook {
    if (!name.trim()) throw new Error('A story name cannot be empty');
    return updateStory(workbook, storyId, (s) => (s.name === name ? s : { ...s, name }));
}

// Removes the story, and the go-to actions and navigation buttons that went to it, like
// removing a sheet does
export function removeStory(workbook: Workbook, storyId: Id): Workbook {
    if (!isStory(workbook, storyId)) throw new Error(`Unknown story "${storyId}"`);
    const goesHere = (action: Workbook['dashboards'][number]['actions'][number]) =>
        action.kind === 'goToSheet' && action.target === storyId;
    const withoutButtons = removeDashboardItems(
        workbook,
        (item) => item.kind === 'navigation' && item.target === storyId,
    );
    return {
        ...withStories(
            withoutButtons,
            storiesOf(workbook).filter((s) => s.id !== storyId),
        ),
        dashboards: withoutButtons.dashboards.map((dashboard) =>
            dashboard.actions.some(goesHere)
                ? { ...dashboard, actions: dashboard.actions.filter((a) => !goesHere(a)) }
                : dashboard,
        ),
        order: workbook.order.filter((id) => id !== storyId),
    };
}

export type StoryOptions = Partial<Pick<Story, 'showTitle' | 'size' | 'navigator'>>;

export function setStoryOptions(workbook: Workbook, storyId: Id, options: StoryOptions): Workbook {
    return updateStory(workbook, storyId, (story) => {
        const next = { ...story, ...options };
        return sameValue(next, story) ? story : next;
    });
}

export function setNavigator(workbook: Workbook, storyId: Id, navigator: NavigatorStyle) {
    return setStoryOptions(workbook, storyId, { navigator });
}

// ---------- story points ----------

export function emptyPointState(): PointState {
    return { filters: {}, parameters: {}, highlights: {}, sets: {} };
}

export interface NewPoint {
    target: Id;
    caption?: string;
    state?: PointState;
    // Where it goes in the story; the end by default
    at?: number;
}

function updatePoints(
    workbook: Workbook,
    storyId: Id,
    update: (points: StoryPoint[]) => StoryPoint[],
): Workbook {
    return updateStory(workbook, storyId, (story) => {
        const points = update(story.points);
        return points === story.points ? story : { ...story, points };
    });
}

function pointIndex(points: StoryPoint[], pointId: Id): number {
    const index = points.findIndex((p) => p.id === pointId);
    if (index === -1) throw new Error(`Unknown story point "${pointId}"`);
    return index;
}

export function addPoint(workbook: Workbook, storyId: Id, point: NewPoint): Workbook {
    const target = findTarget(workbook, point.target);
    if (!target) throw new Error(`A story point shows a sheet or dashboard, not "${point.target}"`);
    return updatePoints(workbook, storyId, (points) => {
        const added: StoryPoint = {
            id: nextId(
                'point',
                points.map((p) => p.id),
            ),
            target: target.id,
            caption: point.caption ?? target.name,
            state: point.state ?? emptyPointState(),
        };
        const at = Math.max(0, Math.min(point.at ?? points.length, points.length));
        return [...points.slice(0, at), added, ...points.slice(at)];
    });
}

// A copy right after the original, state and caption included
export function duplicatePoint(workbook: Workbook, storyId: Id, pointId: Id): Workbook {
    return updatePoints(workbook, storyId, (points) => {
        const at = pointIndex(points, pointId);
        const copy: StoryPoint = {
            ...points[at],
            id: nextId(
                'point',
                points.map((p) => p.id),
            ),
        };
        return [...points.slice(0, at + 1), copy, ...points.slice(at + 1)];
    });
}

// Moves the point at `from` so it ends up at index `to`
export function movePoint(workbook: Workbook, storyId: Id, from: number, to: number): Workbook {
    return updatePoints(workbook, storyId, (points) => {
        if (from < 0 || from >= points.length) throw new Error(`No story point at ${from}`);
        const target = Math.max(0, Math.min(to, points.length - 1));
        if (target === from) return points;
        const next = points.filter((_, i) => i !== from);
        next.splice(target, 0, points[from]);
        return next;
    });
}

export function removePoint(workbook: Workbook, storyId: Id, pointId: Id): Workbook {
    return updatePoints(workbook, storyId, (points) => {
        const at = pointIndex(points, pointId);
        return points.filter((_, i) => i !== at);
    });
}

export function captionPoint(
    workbook: Workbook,
    storyId: Id,
    pointId: Id,
    caption: string,
): Workbook {
    return updatePoints(workbook, storyId, (points) => {
        const at = pointIndex(points, pointId);
        if (points[at].caption === caption) return points;
        return points.map((p, i) => (i === at ? { ...p, caption } : p));
    });
}

// "Update": the point keeps this state from now on
export function setPointState(
    workbook: Workbook,
    storyId: Id,
    pointId: Id,
    state: PointState,
): Workbook {
    return updatePoints(workbook, storyId, (points) => {
        const at = pointIndex(points, pointId);
        if (sameValue(points[at].state, state)) return points;
        return points.map((p, i) => (i === at ? { ...p, state } : p));
    });
}

// ---------- view state ----------

// Highlights as dashboard actions keep them: per target sheet, every match that is on
export type HighlightsLike = ReadonlyMap<Id, readonly PointState['highlights'][string][number][]>;

// What `live` changed on top of `base`: the filters and parameter values that differ, and
// the highlights that are on. Sheets and parameters only in one of them are left out.
export function capturePointState(
    base: Workbook,
    live: Workbook,
    highlights?: HighlightsLike,
): PointState {
    const state = emptyPointState();

    for (const sheet of live.sheets) {
        const original = base.sheets.find((s) => s.id === sheet.id);
        if (!original || original.filters === sheet.filters) continue;
        const before = new Map(original.filters.map((f) => [f.id, f]));
        const after = new Set(sheet.filters.map((f) => f.id));
        const patch: FilterPatch = {
            set: sheet.filters.filter((f) => !before.has(f.id) || !sameValue(before.get(f.id), f)),
            removed: original.filters.filter((f) => !after.has(f.id)).map((f) => f.id),
        };
        if (patch.set.length > 0 || patch.removed.length > 0) state.filters[sheet.id] = patch;
    }

    for (const parameter of live.parameters) {
        const original = base.parameters.find((p) => p.id === parameter.id);
        if (original && !sameValue(original.value, parameter.value)) {
            state.parameters[parameter.id] = parameter.value;
        }
    }

    // Set actions change which members a set holds
    for (const dataSource of live.dataSources) {
        const original = base.dataSources.find((d) => d.id === dataSource.id);
        if (!original || original.fields === dataSource.fields) continue;
        for (const field of dataSource.fields) {
            if (field.source !== 'set') continue;
            const before = original.fields.find((f) => f.id === field.id);
            if (before?.source !== 'set' || sameValue(before.definition, field.definition))
                continue;
            (state.sets[dataSource.id] ??= {})[field.id] = field.definition;
        }
    }

    for (const [sheetId, matches] of highlights ?? []) {
        if (matches.length > 0) state.highlights[sheetId] = [...matches];
    }
    return state;
}

// The workbook as a point shows it: its filter patches and parameter values laid over
// `base`. Patches for sheets or parameters that are gone are skipped. No state, no change.
export function applyPointState(base: Workbook, state: PointState): Workbook {
    const patched = Object.keys(state.filters).length > 0;
    const values = Object.keys(state.parameters).length > 0;
    const sets = Object.keys(state.sets).length > 0;
    if (!patched && !values && !sets) return base;

    const sheets = !patched
        ? base.sheets
        : base.sheets.map((sheet) => {
              const patch = state.filters[sheet.id];
              if (!patch) return sheet;
              const removed = new Set(patch.removed);
              const replaced = new Map(patch.set.map((f) => [f.id, f]));
              const kept = sheet.filters
                  .filter((f) => !removed.has(f.id))
                  .map((f) => replaced.get(f.id) ?? f);
              const added = patch.set.filter((f) => !sheet.filters.some((s) => s.id === f.id));
              return { ...sheet, filters: [...kept, ...added] };
          });

    const parameters = !values
        ? base.parameters
        : base.parameters.map((parameter) =>
              Object.hasOwn(state.parameters, parameter.id)
                  ? { ...parameter, value: state.parameters[parameter.id] as Scalar }
                  : parameter,
          );

    const dataSources = !sets
        ? base.dataSources
        : base.dataSources.map((dataSource) => {
              const definitions = state.sets[dataSource.id];
              if (!definitions) return dataSource;
              return {
                  ...dataSource,
                  fields: dataSource.fields.map((field) =>
                      field.source === 'set' && Object.hasOwn(definitions, field.id)
                          ? { ...field, definition: definitions[field.id] }
                          : field,
                  ),
              };
          });

    return { ...base, sheets, parameters, dataSources };
}

export function isEmptyState(state: PointState): boolean {
    return (
        Object.keys(state.filters).length === 0 &&
        Object.keys(state.parameters).length === 0 &&
        Object.keys(state.highlights).length === 0 &&
        Object.keys(state.sets).length === 0
    );
}

// The highlights of a point, as dashboard actions keep them
export function pointHighlights(state: PointState): HighlightsLike {
    return new Map(Object.entries(state.highlights));
}

// ---------- equality ----------

// Structural equality for plain JSON values; key order doesn't matter
export function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        const other = b as unknown[];
        return a.length === other.length && a.every((item, i) => sameValue(item, other[i]));
    }
    const left = Object.entries(a).filter(([, v]) => v !== undefined);
    const right = Object.entries(b).filter(([, v]) => v !== undefined);
    if (left.length !== right.length) return false;
    const lookup = b as Record<string, unknown>;
    return left.every(
        ([key, value]) => Object.hasOwn(lookup, key) && sameValue(value, lookup[key]),
    );
}
