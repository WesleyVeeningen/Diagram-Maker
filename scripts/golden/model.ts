// fixtures/golden/model: what the app decides before anything is drawn. Show Me
// suggestions, dashboard layouts and edits, drop rules, story edits and the design tokens.
import { solveLayout } from '../../src/dashboard/layout/index.ts';
import * as layoutEdit from '../../src/dashboard/layout/edit.ts';
import { chartCases } from '../../src/showme/cases.ts';
import {
    dataSource as showMeSource,
    blankSheet,
    fields as showMeFields,
} from '../../src/showme/fixtures.ts';
import { suggest } from '../../src/showme/index.ts';
import * as storyModel from '../../src/stories/model.ts';
import { canDrop, type DragItem, type DropTarget } from '../../src/ui/dnd/rules.ts';
import * as tokens from '../../src/ui/theme/tokens.ts';
import { examples, type Dashboard, type Sheet, type Workbook } from '../../src/spec/index.ts';
import { ordersWorkbook } from '../../src/spec/examples/orders.ts';
import { plain } from './canonical.ts';
import type { Files } from './io.ts';
import { everything } from './workbooks.ts';

function showMe() {
    const cases = chartCases.flatMap((c) =>
        [
            ['enabledWith', c.enabledWith],
            ['disabledWith', c.disabledWith],
            ['rich', c.rich],
        ].map(([kind, selected]) => ({
            chart: c.chart,
            selection: kind as string,
            selected: selected as string[],
        })),
    );
    // Plus an empty selection and a selection that is already in the view
    const view: Sheet = blankSheet({
        rows: [{ id: 'p1', field: 'region' }],
        columns: [{ id: 'p2', field: 'sales', aggregation: 'sum' }],
    });
    const extra = [
        { chart: 'any', selection: 'empty', selected: [] as string[], sheet: blankSheet() },
        { chart: 'any', selection: 'in-the-view', selected: ['category'], sheet: view },
        {
            chart: 'any',
            selection: 'dates-and-measures',
            selected: ['order_date', 'sales', 'profit'],
            sheet: blankSheet(),
        },
        { chart: 'any', selection: 'geo', selected: ['state', 'sales'], sheet: blankSheet() },
        {
            chart: 'any',
            selection: 'two-measures',
            selected: ['sales', 'profit'],
            sheet: blankSheet(),
        },
    ];
    return [...cases.map((c) => ({ ...c, sheet: blankSheet() })), ...extra].map((c) => {
        const suggestions = suggest(c.selected, c.sheet, showMeFields);
        return {
            selection: `${c.chart}/${c.selection}`,
            selected: c.selected,
            sheet: c.sheet,
            suggestions: suggestions.map((s) => ({
                chart: s.chart,
                label: s.label,
                enabled: s.enabled,
                score: s.score,
                reason: s.reason,
            })),
            // The first enabled chart, applied: the sheet it makes
            appliedFirst: (() => {
                const first = suggestions.find((s) => s.enabled);
                return first ? { chart: first.chart, sheet: first.apply(c.sheet) } : null;
            })(),
        };
    });
}

const viewports = [
    { width: 1440, height: 900 },
    { width: 800, height: 600 },
    { width: 375, height: 667 },
    { width: 100, height: 100 },
];

function layouts() {
    const dashboards: { name: string; dashboard: Dashboard }[] = [
        ...examples.flatMap((e) =>
            e.workbook.dashboards.map((d) => ({ name: `example-${e.id}-${d.id}`, dashboard: d })),
        ),
        ...Object.entries(everything).flatMap(([name, wb]) =>
            wb.dashboards.map((d) => ({ name: `${name}-${d.id}`, dashboard: d })),
        ),
    ];
    return dashboards.map(({ name, dashboard }) => ({
        name,
        dashboard,
        solved: viewports.map((viewport) => ({
            viewport,
            layout: solveLayout(dashboard, viewport),
        })),
    }));
}

// Layout edits: a script of calls on one dashboard, the dashboard after each step
type Edit = { call: string; args: unknown[] };
const editScript: Edit[] = [
    {
        call: 'addTiled',
        args: [
            { kind: 'text', text: 'Left' },
            { nodeId: 'ROOT', edge: 'fill' },
        ],
    },
    {
        call: 'addTiled',
        args: [
            { kind: 'text', text: 'Right' },
            { nodeId: 'LAST', edge: 'right' },
        ],
    },
    { call: 'addTiled', args: [{ kind: 'blank' }, { nodeId: 'LAST', edge: 'bottom' }] },
    { call: 'addTiled', args: [{ kind: 'blank' }, { nodeId: 'LAST', edge: 'top' }] },
    {
        call: 'addFloating',
        args: [
            { kind: 'text', text: 'Floating' },
            { x: 10.4, y: 20.6, width: 200, height: 100 },
        ],
    },
    { call: 'setDistributeEvenly', args: ['ROOT', true] },
    { call: 'setTileSize', args: ['LAST', { mode: 'fixed', px: 240 }] },
    { call: 'setDashboardSize', args: [{ mode: 'fixed', width: 1000, height: 700 }] },
    { call: 'removeNode', args: ['LAST'] },
    { call: 'setDashboardSize', args: [{ mode: 'automatic' }] },
];

function dashboardEdits() {
    let dashboard: Dashboard = {
        id: 'd',
        name: 'D',
        size: { mode: 'range', minWidth: 400, minHeight: 300, maxWidth: 1200, maxHeight: 900 },
        root: {
            id: 'n1',
            type: 'container',
            direction: 'vertical',
            distributeEvenly: false,
            children: [],
        },
        floating: [],
        actions: [],
    };
    const edits = layoutEdit as unknown as Record<string, (...args: unknown[]) => Dashboard>;
    const steps = editScript.map((raw) => {
        // Resolve the ids the script names: the root, and the newest tiled node
        const ids = collectIds(dashboard);
        const resolve = (value: unknown): unknown => {
            const text = JSON.stringify(value) ?? 'null';
            return JSON.parse(
                text
                    .replace('"ROOT"', JSON.stringify(dashboard.root.id))
                    .replace('"LAST"', JSON.stringify(ids.at(-1) ?? dashboard.root.id)),
            );
        };
        const args = resolve(raw.args) as unknown[];
        try {
            dashboard = edits[raw.call](dashboard, ...args);
            return { call: raw.call, args, dashboard: plain(dashboard) };
        } catch (error) {
            return { call: raw.call, args, error: String(error), dashboard: plain(dashboard) };
        }
    });
    return { script: plain(editScript), steps };
}

function collectIds(dashboard: Dashboard): string[] {
    const ids: string[] = [];
    const walk = (node: Dashboard['root']) => {
        ids.push(node.id);
        if (node.type === 'container') node.children.forEach(walk);
    };
    walk(dashboard.root);
    return ids;
}

function dropRules() {
    const sources = [
        ['example-ex1', examples.find((e) => e.id === 'ex1')!.workbook],
        ['example-ex7', examples.find((e) => e.id === 'ex7')!.workbook],
        ['everything-sheet', everything['everything-sheet']],
        ['empty', ordersWorkbook([blankSheet() as Sheet])],
    ] as const;
    return sources.map(([name, workbook]) => {
        const sheet = workbook.sheets[0];
        const dataSource = workbook.dataSources.find((d) => d.id === sheet.dataSourceId)!;
        const items: DragItem[] = [
            ...dataSource.fields.map((f): DragItem => ({ kind: 'field', fieldId: f.id })),
            ...[...sheet.columns, ...sheet.rows, ...sheet.pages].map((p): DragItem => ({
                kind: 'pill',
                pillId: p.id,
            })),
            ...sheet.layers.flatMap((l) =>
                [
                    l.encodings.color,
                    l.encodings.size,
                    l.encodings.shape,
                    ...l.encodings.label,
                ].flatMap((p) => (p ? [{ kind: 'pill', pillId: p.id } as DragItem] : [])),
            ),
            ...sheet.filters.map((f): DragItem => ({ kind: 'filter', filterId: f.id })),
        ];
        const targets: DropTarget[] = [
            { kind: 'shelf', shelf: 'columns' },
            { kind: 'shelf', shelf: 'rows' },
            { kind: 'shelf', shelf: 'pages' },
            { kind: 'filters' },
            ...(
                ['color', 'size', 'shape', 'path', 'angle', 'label', 'detail', 'tooltip'] as const
            ).map((encoding): DropTarget => ({ kind: 'encoding', encoding })),
            { kind: 'remove' },
        ];
        return {
            workbook: name,
            sheet: sheet.id,
            verdicts: items.flatMap((item) =>
                targets.map((target) => {
                    let verdict: string;
                    try {
                        verdict = canDrop(item, target, sheet, workbook);
                    } catch (error) {
                        verdict = `throws: ${String(error)}`;
                    }
                    return { item, target, verdict };
                }),
            ),
        };
    });
}

// Story edits: helper calls on a workbook with two sheets and a dashboard
function storyScript() {
    const base = JSON.parse(JSON.stringify(everything['everything-dashboard'])) as Workbook;
    base.stories = [];
    base.order = base.order.filter((id) => !id.startsWith('story'));
    const calls: Edit[] = [
        { call: 'addStory', args: [{}] },
        {
            call: 'addStory',
            args: [{ name: 'Second', size: { mode: 'fixed', width: 800, height: 600 } }],
        },
        { call: 'renameStory', args: ['story1', 'Renamed'] },
        { call: 'setStoryOptions', args: ['story1', { showTitle: false, navigator: 'arrows' }] },
        { call: 'setNavigator', args: ['story1', 'numbers'] },
        { call: 'addPoint', args: ['story1', { target: 'sheet1', caption: 'One' }] },
        { call: 'addPoint', args: ['story1', { target: 'dash1', caption: 'Two' }] },
        { call: 'addPoint', args: ['story1', { target: 'sheet2', caption: 'Zero', at: 0 }] },
        { call: 'addPoint', args: ['story1', { target: 'nope' }] },
        { call: 'duplicatePoint', args: ['story1', 'point1'] },
        { call: 'movePoint', args: ['story1', 0, 2] },
        { call: 'captionPoint', args: ['story1', 'point2', 'Captioned — ünï'] },
        {
            call: 'setPointState',
            args: [
                'story1',
                'point2',
                { filters: {}, parameters: { top_n: 4 }, highlights: {}, sets: {} },
            ],
        },
        { call: 'removePoint', args: ['story1', 'point1'] },
        { call: 'removePoint', args: ['story1', 'ghost'] },
        { call: 'removeStory', args: ['story2'] },
    ];
    let workbook = base;
    const model = storyModel as unknown as Record<string, (...args: unknown[]) => Workbook>;
    const steps = calls.map((raw) => {
        try {
            workbook = model[raw.call](workbook, ...raw.args);
            return { ...raw, workbook: plain(workbook) };
        } catch (error) {
            return {
                ...raw,
                error: error instanceof Error ? error.message : String(error),
                workbook: plain(workbook),
            };
        }
    });
    return { start: plain(base), steps };
}

export function writeModel(files: Files) {
    files.json('golden/model/tokens.json', {
        description:
            'The design tokens of src/ui/theme/tokens.ts, as the renderer and exports read them',
        tokens: plain({ ...tokens }),
    });
    files.json('golden/model/show-me.json', {
        description:
            'suggest(selected, sheet, fields) for each Show Me chart and some mixed selections; the fields are src/showme/fixtures.ts',
        dataSource: plain(showMeSource),
        cases: plain(showMe()),
    });
    files.json('golden/model/dashboard-layouts.json', {
        description:
            'solveLayout(dashboard, viewport) for the example dashboards at four viewport sizes',
        cases: plain(layouts()),
    });
    files.json('golden/model/dashboard-edits.json', plain(dashboardEdits()));
    files.json('golden/model/drop-rules.json', {
        description: 'canDrop(item, target, sheet, workbook): yes, no or replace',
        cases: dropRules(),
    });
    files.json('golden/model/story-edits.json', plain(storyScript()));
}
