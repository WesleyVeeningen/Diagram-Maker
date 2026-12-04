// Shared setup for the spec tests. Not exported from index.ts.
import { emptySheet } from './helpers/workbook.ts';
import { examples } from './examples/index.ts';
import { ordersDataSource, ordersWorkbook } from './examples/orders.ts';
import { validate } from './validate.ts';
import type { Action } from './dashboard.ts';
import type { Story } from './story.ts';
import { workbookSchema, type Workbook } from './workbook.ts';

// The orders data source with one blank sheet ("sheet1"), frozen so a helper that mutates
// its input fails loudly
export function blankWorkbook(): Workbook {
    return deepFreeze(
        ordersWorkbook([emptySheet('sheet1', 'Sheet 1', 'orders')], ordersDataSource),
    );
}

export function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

// Passes the schema and validate() without diagnostics
export function expectValid(workbook: Workbook) {
    const parsed = workbookSchema.safeParse(workbook);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    expect(validate(workbook)).toEqual([]);
}

export function sheetOf(workbook: Workbook, id = 'sheet1') {
    const sheet = workbook.sheets.find((s) => s.id === id);
    if (!sheet) throw new Error(`No sheet ${id}`);
    return sheet;
}

// The dashboard example with a story between its tabs: a point on a sheet with a filter
// patch, one on the dashboard with a parameter value, set members and a highlight, and a
// go-to action aimed at the story
export function storyWorkbook(): Workbook {
    const base = examples.find((e) => e.id === 'dashboard')!.workbook;
    const goToStory: Action = {
        kind: 'goToSheet',
        id: 'action3',
        name: 'Tell the story',
        sources: ['sheet2'],
        runOn: 'menu',
        target: 'story1',
    };
    const story: Story = {
        id: 'story1',
        name: 'Sales story',
        showTitle: true,
        size: { mode: 'automatic' },
        navigator: 'captions',
        points: [
            {
                id: 'point1',
                target: 'sheet1',
                caption: 'Consumer only',
                state: {
                    filters: {
                        sheet1: {
                            set: [
                                {
                                    id: 'f1',
                                    field: 'segment',
                                    stage: 'context',
                                    condition: {
                                        kind: 'list',
                                        values: ['Consumer'],
                                        exclude: false,
                                    },
                                },
                            ],
                            removed: ['f2'],
                        },
                    },
                    parameters: {},
                    highlights: {},
                    sets: {},
                },
            },
            {
                id: 'point2',
                target: 'dashboard1',
                caption: 'Top customers',
                state: {
                    filters: {},
                    parameters: { top_n: 10 },
                    highlights: {
                        sheet1: [
                            {
                                fields: [{ field: 'customer_name', dataType: 'string' }],
                                tuples: [['Ana Silva']],
                            },
                        ],
                    },
                    sets: {
                        orders: {
                            top_customers: {
                                kind: 'fixed',
                                members: ['Ana Silva'],
                            },
                        },
                    },
                },
            },
        ],
    };
    return deepFreeze({
        ...base,
        dashboards: base.dashboards.map((dashboard) => ({
            ...dashboard,
            actions: [...dashboard.actions, goToStory],
        })),
        stories: [story],
        order: ['sheet1', 'story1', 'sheet2', 'sheet3', 'dashboard1'],
    });
}
