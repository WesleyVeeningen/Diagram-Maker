// fixtures/spec/*: the workbook files both apps read, and what each must do with them.
import {
    examples,
    migrations,
    ordersDataSource,
    validate,
    type Workbook,
} from '../../src/spec/index.ts';
import { openWorkbook, saveWorkbook } from '../../src/workbook/index.ts';
import { plain } from './canonical.ts';
import { helperScripts, runHelperScript } from './helperScripts.ts';
import type { Files } from './io.ts';
import { everything } from './workbooks.ts';

// Workbook JSON edited by hand in the cases below, where the point is to break the types
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

// ---------------------------------------------------------------------------------------
// valid: canonical .dmw files. Open, save, the same bytes.
// ---------------------------------------------------------------------------------------

// Edge cases of the canonical writer (architecture.md §5.2). Written so that every one of
// them is spelled the way saveWorkbook writes it, which the round trip below checks.
function edgeWorkbook(): Workbook {
    const composed = 'café'; // é as one scalar
    const decomposed = 'café'; // e + combining acute accent
    const field = (id: string, name: string) => ({
        id,
        name,
        source: 'column' as const,
        column: id,
        dataType: 'string' as const,
        role: 'dimension' as const,
        kind: 'discrete' as const,
        defaultAggregation: 'count' as const,
    });
    const sheet = (id: string, rows: string[]) => ({
        id,
        name: `Sheet ${id}`,
        dataSourceId: 'orders',
        columns: [],
        rows: rows.map((f, i) => ({ id: `p${i + 1}`, field: f })),
        pages: [],
        filters: [],
        measureValues: [],
        layers: [
            {
                id: 'l1',
                markType: 'auto' as const,
                encodings: { label: [], detail: [], tooltip: [] },
            },
        ],
        options: {
            showEmptyRows: false,
            showEmptyColumns: false,
            stack: 'auto' as const,
            aggregateMeasures: true,
        },
        totals: {
            rowGrandTotals: false,
            columnGrandTotals: false,
            rowGrandTotalsAt: 'right' as const,
            columnGrandTotalsAt: 'bottom' as const,
            using: 'automatic' as const,
        },
        analytics: [],
    });
    return {
        version: 1,
        dataSources: [
            {
                ...ordersDataSource,
                fields: [
                    ...ordersDataSource.fields,
                    // Two ids that look the same and are not
                    field(composed, 'Café (composed)'),
                    field(decomposed, 'Café (decomposed)'),
                    {
                        ...field('Zoë', 'Zoë'),
                        // Keys that look like array indexes come first, in numeric order,
                        // and members with accents, surrogate pairs and a lone surrogate
                        aliases: {
                            b: 'B',
                            '10': 'ten',
                            [composed]: 'composed',
                            [decomposed]: 'decomposed',
                            '2': 'two',
                            a: 'A',
                            '01': 'zero one',
                            '4294967295': 'not an index',
                            '😀': 'emoji',
                            '\ud800': 'lone surrogate',
                            ' ': 'line separator',
                            'quote"back\\slash/': 'escapes',
                        },
                    },
                ],
                // Empty arrays above (transforms, extract filters) and an empty object here
                hierarchies: [],
            },
        ],
        parameters: [
            // Numbers at the edges of how a number is written
            { id: 'big', name: 'Big', dataType: 'float', value: 1e21, allowed: { kind: 'all' } },
            {
                id: 'small',
                name: 'Small',
                dataType: 'float',
                value: 1e-7,
                allowed: { kind: 'all' },
            },
            {
                id: 'safe',
                name: 'Safe',
                dataType: 'float',
                value: 9007199254740992,
                allowed: {
                    kind: 'range',
                    min: -9007199254740992,
                    max: 9007199254740992,
                    step: 0.1,
                },
            },
            {
                id: 'fraction',
                name: 'Fraction',
                dataType: 'float',
                value: 0.1 + 0.2,
                allowed: { kind: 'all' },
            },
            {
                id: 'wide',
                name: 'Wide',
                dataType: 'float',
                value: 123456789012345680000,
                allowed: { kind: 'all' },
            },
            {
                id: 'tiny',
                name: 'Tiny',
                dataType: 'float',
                value: 5e-324,
                allowed: { kind: 'all' },
            },
            {
                id: 'max',
                name: 'Max',
                dataType: 'float',
                value: Number.MAX_VALUE,
                allowed: { kind: 'all' },
            },
            {
                id: 'negative',
                name: 'Negative',
                dataType: 'float',
                value: -1.5e-9,
                allowed: { kind: 'all' },
            },
            // A key that is missing (no alias) next to a value that is null
            {
                id: 'blank',
                name: 'Blank',
                dataType: 'string',
                value: null,
                allowed: {
                    kind: 'list',
                    values: [{ value: null }, { value: '', alias: 'empty' }, { value: 'x' }],
                },
            },
            { id: 'text', name: 'Text', dataType: 'string', value: '', allowed: { kind: 'all' } },
        ],
        // Sheet ids that are array indexes
        sheets: [sheet('10', [composed]), sheet('2', [decomposed]), sheet('b', ['Zoë'])],
        dashboards: [],
        stories: [
            {
                id: 'story',
                name: 'Index-like keys',
                showTitle: true,
                size: { mode: 'automatic' },
                navigator: 'captions',
                points: [
                    {
                        id: 'point',
                        target: '2',
                        caption: 'Keys "2" and "10" sort before "b"',
                        state: {
                            filters: {
                                b: { set: [], removed: [] },
                                '10': { set: [], removed: ['f'] },
                                '2': { set: [], removed: [] },
                            },
                            parameters: { text: 'x', '10': 1, '2': null },
                            highlights: {},
                            sets: {},
                        },
                    },
                ],
            },
        ],
        order: ['10', '2', 'b', 'story'],
    };
}

// What the writer must do with input that is not canonical: the input text, and what it
// opens and saves as
function canonicalPairs(): { name: string; input: string; why: string }[] {
    const workbook = (patch: (w: Workbook) => void): Workbook => {
        const w = JSON.parse(saveWorkbook(everything['everything-data'])) as Workbook;
        patch(w);
        return w;
    };
    const withParameter = (value: unknown) =>
        workbook((w) => {
            w.parameters = [
                {
                    id: 'p',
                    name: 'P',
                    dataType: 'float',
                    value: value as number,
                    allowed: { kind: 'all' },
                },
            ];
        });
    const pretty = (w: unknown, indent: number | string = 4) => JSON.stringify(w, null, indent);

    return [
        {
            name: 'negative-zero',
            why: 'A -0 is written as 0',
            input: pretty(withParameter(0)).replace('"value": 0,', '"value": -0,'),
        },
        {
            name: 'number-spelling',
            why: 'Numbers are rewritten the way String(number) writes them: 1E21 becomes 1e+21',
            input: pretty(withParameter(1e21)).replace('1e+21', '1E21'),
        },
        {
            name: 'integer-spelling',
            why: '2.0 and 1e2 are the numbers 2 and 100',
            input: pretty(withParameter(100)).replace('"value": 100,', '"value": 1e2,'),
        },
        {
            name: 'four-space-indent-crlf',
            why: 'Indentation and line endings are rewritten: two spaces and a single \\n',
            input: pretty(everything['everything-server'], 4).replace(/\n/g, '\r\n'),
        },
        {
            name: 'compact-and-unsorted',
            why: 'Keys are sorted at every level, whitespace is dropped and added back',
            input: JSON.stringify(
                JSON.parse(saveWorkbook(everything['everything-server']), (_key, value) =>
                    value && typeof value === 'object' && !Array.isArray(value)
                        ? Object.fromEntries(Object.entries(value).reverse())
                        : value,
                ),
            ),
        },
        {
            name: 'byte-order-mark',
            why: 'A byte order mark in front is ignored',
            input: '﻿' + saveWorkbook(everything['everything-server']),
        },
        {
            name: 'escapes',
            why: 'Strings are rewritten with only the escapes JSON.stringify writes: é, / and \\u2028 stay as characters; a lone surrogate stays escaped',
            input: pretty(
                workbook((w) => {
                    w.dataSources[0].name = 'Orders';
                }),
            ).replace(
                '"name": "Orders"',
                '"name": "Orders \\u00e9 \\/ \\u2028 \\ud800 \\ud83d\\ude00"',
            ),
        },
        {
            name: 'duplicate-keys',
            why: 'When a key appears twice the last one wins (JSON.parse)',
            input: pretty(everything['everything-server']).replace(
                '"version": 1,',
                '"version": 7,\n    "version": 1,',
            ),
        },
    ];
}

// ---------------------------------------------------------------------------------------
// invalid: files that must not open
// ---------------------------------------------------------------------------------------

function invalidCases(): { name: string; reason: string; text: string }[] {
    const good = JSON.parse(saveWorkbook(examples[0].workbook)) as Loose;
    const edit = (patch: (w: Loose) => void) => {
        const copy = structuredClone(good);
        patch(copy);
        return JSON.stringify(copy, null, 2) + '\n';
    };
    return [
        { name: 'not-json', reason: 'The text is not JSON', text: '{ "version": 1, ' },
        { name: 'empty-file', reason: 'An empty file', text: '' },
        { name: 'json-array', reason: 'The root is an array, not an object', text: '[]\n' },
        { name: 'json-null', reason: 'The root is null', text: 'null\n' },
        { name: 'json-string', reason: 'The root is a string', text: '"workbook"\n' },
        { name: 'missing-version', reason: 'No version', text: edit((w) => delete w.version) },
        {
            name: 'future-version',
            reason: 'A version this build does not know',
            text: edit((w) => (w.version = 2)),
        },
        {
            name: 'version-zero',
            reason: 'Version 0 has no migration',
            text: edit((w) => (w.version = 0)),
        },
        {
            name: 'version-string',
            reason: 'The version is a string',
            text: edit((w) => (w.version = '1')),
        },
        {
            name: 'version-float',
            reason: 'The version is 1.5',
            text: edit((w) => (w.version = 1.5)),
        },
        {
            name: 'unknown-root-key',
            reason: 'An unknown key at the root: strict objects reject it',
            text: edit((w) => (w.colour = 'red')),
        },
        {
            name: 'missing-sheets',
            reason: 'A required key is missing',
            text: edit((w) => delete w.sheets),
        },
        {
            name: 'sheets-not-array',
            reason: 'sheets is an object',
            text: edit((w) => (w.sheets = {})),
        },
        {
            name: 'null-for-array',
            reason: 'null where an array is required (null is not the same as missing)',
            text: edit((w) => (w.parameters = null)),
        },
        {
            name: 'unknown-sheet-key',
            reason: 'An unknown key inside a sheet',
            text: edit((w) => (w.sheets[0].zoom = 2)),
        },
        {
            name: 'unknown-pill-key',
            reason: 'An unknown key inside a pill',
            text: edit((w) => (w.sheets[0].columns[0].colour = 'red')),
        },
        {
            name: 'bad-enum',
            reason: 'A mark type that does not exist',
            text: edit((w) => (w.sheets[0].layers[0].markType = 'donut')),
        },
        {
            name: 'bad-aggregation',
            reason: 'An aggregation that does not exist',
            text: edit((w) => (w.sheets[0].rows[0].aggregation = 'total')),
        },
        {
            name: 'bad-connection-kind',
            reason: 'A union with a kind that no branch has',
            text: edit((w) => (w.dataSources[0].connection.kind = 'ftp')),
        },
        {
            name: 'connection-mixed-branches',
            reason: 'A file connection with a server key',
            text: edit((w) => (w.dataSources[0].connection.server = 'x')),
        },
        {
            name: 'empty-name',
            reason: 'A name must not be empty',
            text: edit((w) => (w.sheets[0].name = '')),
        },
        {
            name: 'empty-id',
            reason: 'An id must not be empty',
            text: edit((w) => (w.sheets[0].id = '')),
        },
        {
            name: 'number-for-string',
            reason: 'A number where text is required',
            text: edit((w) => (w.sheets[0].name = 7)),
        },
        {
            name: 'string-for-boolean',
            reason: 'Text where a boolean is required',
            text: edit((w) => (w.sheets[0].options.showEmptyRows = 'yes')),
        },
        {
            name: 'bad-week-start',
            reason: 'A week start that is not sunday or monday',
            text: edit((w) => (w.dataSources[0].weekStart = 'friday')),
        },
        {
            name: 'bad-filter-condition',
            reason: 'A filter condition of a kind that does not exist',
            text: edit(
                (w) =>
                    (w.sheets[0].filters = [
                        {
                            id: 'f1',
                            field: 'region',
                            stage: 'dimension',
                            condition: { kind: 'sounds-like', values: [] },
                        },
                    ]),
            ),
        },
        {
            name: 'bad-filter-stage',
            reason: 'A filter stage that does not exist',
            text: edit(
                (w) =>
                    (w.sheets[0].filters = [
                        {
                            id: 'f1',
                            field: 'region',
                            stage: 'extract',
                            condition: { kind: 'list', values: [], exclude: false },
                        },
                    ]),
            ),
        },
        {
            name: 'non-integer-n',
            reason: 'A Top N that is not a whole number',
            text: edit(
                (w) =>
                    (w.sheets[0].filters = [
                        {
                            id: 'f1',
                            field: 'region',
                            stage: 'dimension',
                            condition: {
                                kind: 'topN',
                                direction: 'top',
                                n: 2.5,
                                by: 'sales',
                                aggregation: 'sum',
                            },
                        },
                    ]),
            ),
        },
        {
            name: 'bad-scalar',
            reason: 'An object where a scalar is required',
            text: edit(
                (w) =>
                    (w.sheets[0].filters = [
                        {
                            id: 'f1',
                            field: 'region',
                            stage: 'dimension',
                            condition: { kind: 'list', values: [{}], exclude: false },
                        },
                    ]),
            ),
        },
        {
            name: 'bad-layout-node',
            reason: 'A dashboard layout node without a type',
            text: edit(
                (w) =>
                    (w.dashboards = [
                        {
                            id: 'd',
                            name: 'D',
                            size: { mode: 'automatic' },
                            root: { id: 'r', children: [] },
                            floating: [],
                            actions: [],
                        },
                    ]),
            ),
        },
        {
            name: 'negative-weight',
            reason: 'A fill weight must be above zero',
            text: edit(
                (w) =>
                    (w.dashboards = [
                        {
                            id: 'd',
                            name: 'D',
                            size: { mode: 'automatic' },
                            root: {
                                id: 'r',
                                type: 'container',
                                direction: 'vertical',
                                distributeEvenly: false,
                                size: { mode: 'fill', weight: -1 },
                                children: [],
                            },
                            floating: [],
                            actions: [],
                        },
                    ]),
            ),
        },
        {
            name: 'bad-forecast-interval',
            reason: 'A prediction interval that is not 0.9, 0.95, 0.99 or null',
            text: edit(
                (w) =>
                    (w.sheets[0].analytics = [
                        {
                            kind: 'forecast',
                            id: 'a',
                            length: { mode: 'auto' },
                            model: { mode: 'auto' },
                            ignoreLast: 0,
                            fillMissingWithZero: false,
                            predictionInterval: 0.5,
                        },
                    ]),
            ),
        },
        {
            name: 'bad-story-navigator',
            reason: 'A story navigator that does not exist',
            text: edit(
                (w) =>
                    (w.stories = [
                        {
                            id: 's',
                            name: 'S',
                            showTitle: true,
                            size: { mode: 'automatic' },
                            navigator: 'tabs',
                            points: [],
                        },
                    ]),
            ),
        },
        {
            name: 'trailing-comma',
            reason: 'A trailing comma is not JSON',
            text: '{"version": 1,}\n',
        },
        { name: 'nan-number', reason: 'NaN is not JSON', text: '{"version": NaN}\n' },
    ];
}

// ---------------------------------------------------------------------------------------
// diagnostics: files that open, with problems validate() reports
// ---------------------------------------------------------------------------------------

function diagnosticCases(): { name: string; why: string; workbook: Workbook }[] {
    const make = (patch: (w: Loose) => void): Workbook => {
        const copy = structuredClone(examples[0].workbook);
        patch(copy);
        return copy;
    };
    const dash = structuredClone(everything['everything-dashboard']);
    const dashWith = (patch: (w: Loose) => void): Workbook => {
        const copy = structuredClone(dash);
        patch(copy);
        return copy;
    };
    return [
        {
            name: 'clean',
            why: 'No problems: validate() returns an empty list',
            workbook: make(() => {}),
        },
        {
            name: 'duplicate-sheet-id',
            why: 'Two sheets with one id',
            workbook: make((w) => w.sheets.push(structuredClone(w.sheets[0]))),
        },
        {
            name: 'unknown-field',
            why: 'A pill points at a field the data source does not have',
            workbook: make((w) => (w.sheets[0].rows[0].field = 'nope')),
        },
        {
            name: 'unknown-data-source',
            why: 'A sheet points at a data source that is not there',
            workbook: make((w) => (w.sheets[0].dataSourceId = 'missing')),
        },
        {
            name: 'duplicate-pill-id',
            why: 'Two pills with one id on a sheet',
            workbook: make((w) => (w.sheets[0].columns[0].id = w.sheets[0].rows[0].id)),
        },
        {
            name: 'order-lists-unknown',
            why: 'The tab order names an id that is not in the workbook',
            workbook: make((w) => w.order.push('ghost')),
        },
        {
            name: 'order-misses-sheet',
            why: 'A sheet that the tab order leaves out',
            workbook: make((w) => (w.order = [])),
        },
        {
            name: 'unknown-parameter',
            why: 'A filter reads a parameter that does not exist',
            workbook: make(
                (w) =>
                    (w.sheets[0].filters = [
                        {
                            id: 'f1',
                            field: 'sales',
                            stage: 'dimension',
                            condition: {
                                kind: 'range',
                                min: { parameter: 'none' },
                                includeNull: false,
                            },
                        },
                    ]),
            ),
        },
        {
            name: 'dual-axis-alone',
            why: 'A dual axis flag on the first pill',
            workbook: make((w) => (w.sheets[0].rows[0].dualAxis = { synchronized: true })),
        },
        {
            name: 'dashboard-unknown-sheet',
            why: 'A dashboard tile shows a sheet that is not there',
            workbook: dashWith(
                (w) => (w.dashboards[0].root.children[0].children[0].item.sheetId = 'ghost'),
            ),
        },
        {
            name: 'action-unknown-target',
            why: 'An action targets a sheet that is not there',
            workbook: dashWith((w) => (w.dashboards[0].actions[0].targets = ['ghost'])),
        },
        {
            name: 'action-unknown-parameter',
            why: 'A parameter action names a parameter that is not there',
            workbook: dashWith(
                (w) =>
                    (w.dashboards[0].actions.find(
                        (a: Loose) => a.kind === 'parameter',
                    ).parameterId = 'ghost'),
            ),
        },
        {
            name: 'story-unknown-target',
            why: 'A story point shows an id that is not there',
            workbook: dashWith((w) => (w.stories[0].points[0].target = 'ghost')),
        },
        {
            name: 'filter-from-unknown-action',
            why: 'A filter written by an action that is gone (a warning)',
            workbook: dashWith((w) => (w.dashboards[0].actions = [])),
        },
        {
            name: 'hierarchy-unknown-level',
            why: 'A hierarchy level that is not a field',
            workbook: make((w) =>
                w.dataSources[0].hierarchies.push({
                    id: 'h',
                    name: 'H',
                    levels: ['region', 'nope'],
                }),
            ),
        },
        {
            name: 'group-of-unknown-field',
            why: 'A group over a field that is not there',
            workbook: make((w) =>
                w.dataSources[0].fields.push({
                    id: 'g',
                    name: 'G',
                    source: 'group',
                    of: 'nope',
                    groups: [],
                    includeOther: false,
                    dataType: 'string',
                    role: 'dimension',
                    kind: 'discrete',
                    defaultAggregation: 'count',
                }),
            ),
        },
        {
            name: 'parameter-value-not-allowed',
            why: 'A parameter whose value is outside its list',
            workbook: make((w) =>
                w.parameters.push({
                    id: 'p',
                    name: 'P',
                    dataType: 'string',
                    value: 'zzz',
                    allowed: { kind: 'list', values: [{ value: 'a' }] },
                }),
            ),
        },
    ];
}

// ---------------------------------------------------------------------------------------
// The writer
// ---------------------------------------------------------------------------------------

export function writeSpec(files: Files) {
    // valid
    const valid: Record<string, Workbook> = {};
    for (const example of examples) {
        valid[`example-${example.id}`] = example.workbook;
    }
    Object.assign(valid, everything, { 'edge-canonical': edgeWorkbook() });
    for (const [name, workbook] of Object.entries(valid)) {
        const text = saveWorkbook(workbook);
        const opened = openWorkbook(text);
        if (!opened.ok)
            throw new Error(`${name} does not open: ${JSON.stringify(opened.diagnostics)}`);
        if (saveWorkbook(opened.value) !== text) throw new Error(`${name} is not canonical`);
        const errors = opened.diagnostics.filter((d) => d.severity === 'error');
        if (errors.length > 0) throw new Error(`${name} has errors: ${JSON.stringify(errors)}`);
        files.text(`spec/valid/${name}.dmw`, text);
    }

    // canonical: input that is not canonical, and the canonical text it must become
    for (const { name, input, why } of canonicalPairs()) {
        const opened = openWorkbook(input);
        if (!opened.ok)
            throw new Error(
                `canonical/${name} does not open: ${JSON.stringify(opened.diagnostics)}`,
            );
        const output = saveWorkbook(opened.value);
        if (input === output) throw new Error(`canonical/${name} is already canonical`);
        files.text(`spec/canonical/${name}.input.dmw`, input);
        files.text(`spec/canonical/${name}.dmw`, output);
        files.json(`spec/canonical/${name}.json`, { why });
    }

    // invalid
    for (const { name, reason, text } of invalidCases()) {
        const opened = openWorkbook(text);
        if (opened.ok) throw new Error(`invalid/${name} opens`);
        files.text(`spec/invalid/${name}.dmw`, text);
        // The message is the web app's wording. The Mac app only has to reject the file.
        files.json(`spec/invalid/${name}.json`, {
            reason,
            webMessages: opened.diagnostics.map((d) => d.message),
        });
    }

    // diagnostics
    for (const { name, why, workbook } of diagnosticCases()) {
        const text = saveWorkbook(workbook);
        const opened = openWorkbook(text);
        if (!opened.ok)
            throw new Error(
                `diagnostics/${name} does not open: ${JSON.stringify(opened.diagnostics)}`,
            );
        const diagnostics = validate(opened.value);
        if (name !== 'clean' && diagnostics.length === 0)
            throw new Error(`diagnostics/${name} has no problems`);
        files.text(`spec/diagnostics/${name}.dmw`, text);
        files.json(`spec/diagnostics/${name}.json`, { why, diagnostics: plain(diagnostics) });
    }

    if (migrations.length > 0) {
        throw new Error(
            'A migration exists: add the old files and their results to spec/migrations',
        );
    }
    // migrations: one old file per shipped version. Version 1 is the only one.
    files.text(
        'spec/migrations/README.md',
        [
            '# Migrations',
            '',
            'Empty while version 1 is the only workbook version: there is no older file to migrate.',
            '',
            'When `src/spec/migrate.ts` gets its first migration, `pnpm golden` writes here, per shipped',
            'version, `<name>.v<from>.dmw` (the old file) and `<name>.dmw` (what it migrates to).',
            'Both apps open the old file, and must save exactly the second one.',
            '',
        ].join('\n'),
    );

    // helpers: scripts of helper calls, and the workbook after each step
    for (const script of helperScripts) {
        files.json(`spec/helpers/${script.name}.json`, runHelperScript(script));
    }
}
