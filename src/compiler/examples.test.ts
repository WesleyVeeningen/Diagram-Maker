// Every worked example from docs/recon/vizql.md §5 (the specs in src/spec/examples):
// spec in, then (a) the SQL text and (b) the pane layout out. A grid built from a few
// hand-made rows checks the pane grid each example describes. No database here; the same
// examples run against DuckDB in duckdb.test.ts.
import { chartExamples } from '../spec/examples/charts.ts';
import { assemble } from './assemble.ts';
import { compile } from './compile.ts';
import {
    compileOk,
    describeLayout,
    exampleSheet,
    marksQuery,
    normalizeSql,
    table,
} from './testing.ts';

const nullsLast = (column: string) => `"${column}" ASC NULLS LAST`;

describe('vizql.md worked examples', () => {
    it('has a test below for each of the 13 examples', () => {
        expect(chartExamples.map((example) => example.id)).toEqual(
            Array.from({ length: 13 }, (_, i) => `ex${i + 1}`),
        );
    });

    it('Ex 1: bar chart, Category × SUM(Sales)', () => {
        const { sheet, dataSource } = exampleSheet('ex1');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "category" AS "d0", SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL',
                nullsLast('d0'),
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: { algebra: 'Category', headers: ['Category → d0'], axes: [] },
            rows: { algebra: 'SUM(Sales)', headers: [], axes: ['SUM(Sales) → m0 @l1'] },
            pages: [],
            layers: ['l1: bar (auto) stacked'],
        });
        expect(result.plan.lod).toEqual(['d0']);

        // 1 × 3 panes, one bar each, one Sales axis shared by the row
        const rows = table(
            ['d0', 'm0'],
            [
                ['Technology', 300],
                ['Furniture', 100],
                ['Office Supplies', 50],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.rows).toEqual([{ tuple: [], slot: 0 }]);
        expect(grid.cols.map((line) => line.tuple)).toEqual([
            ['Furniture'],
            ['Office Supplies'],
            ['Technology'],
        ]);
        expect(grid.panes.map((pane) => grid.marks[pane.marks[0]].m0)).toEqual([100, 50, 300]);
        expect(grid.panes.every((pane) => pane.yAxes[0] === 'y:p2')).toBe(true);
        expect(grid.axes).toEqual([
            {
                id: 'y:p2',
                orientation: 'y',
                pill: 'p2',
                column: 'm0',
                caption: 'SUM(Sales)',
                side: 'primary',
                domain: [0, 300],
            },
        ]);
    });

    it('Ex 2: text table, Region × YEAR(Order Date) with SUM(Sales) on Label', () => {
        const { sheet, dataSource } = exampleSheet('ex2');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT year("order_date") AS "d0", "region" AS "d1", SUM("sales") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                // Row headers sort before column headers
                `${nullsLast('d1')}, ${nullsLast('d0')}`,
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'YEAR(Order Date)',
                headers: ['YEAR(Order Date) → d0'],
                axes: [],
            },
            rows: { algebra: 'Region', headers: ['Region → d1'], axes: [] },
            pages: [],
            layers: ['l1: text (auto)'],
        });
        expect(result.paneLayout.layers[0].encodings.label).toEqual([
            { pill: 'p3', column: 'm0', caption: 'SUM(Sales)', kind: 'continuous' },
        ]);

        // Rows and Columns always cross each other: 2 × 2 cells, one without data
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                [2023, 'East', 10],
                [2024, 'East', 20],
                [2024, 'West', 30],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.rows).toEqual([{ tuple: ['East'] }, { tuple: ['West'] }]);
        expect(grid.cols).toEqual([{ tuple: [2023] }, { tuple: [2024] }]);
        expect(grid.panes.map((pane) => pane.marks.length)).toEqual([1, 1, 0, 1]);
        expect(grid.axes).toEqual([]);
    });

    it('Ex 3: nesting, Category / Sub-Category × SUM(Profit)', () => {
        const { sheet, dataSource } = exampleSheet('ex3');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "category" AS "d0", "sub_category" AS "d1", SUM("profit") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                `${nullsLast('d0')}, ${nullsLast('d1')}`,
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: { algebra: 'SUM(Profit)', headers: [], axes: ['SUM(Profit) → m0 @l1'] },
            rows: {
                algebra: 'Category / Sub-Category',
                headers: ['Category → d0', 'Sub-Category → d1'],
                axes: [],
            },
            pages: [],
            layers: ['l1: bar (auto) stacked'],
        });

        // Only the combinations in the data: 3 rows, not 2 × 3
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                ['Furniture', 'Chairs', 5],
                ['Furniture', 'Tables', -2],
                ['Technology', 'Phones', 9],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.rows.map((line) => line.tuple)).toEqual([
            ['Furniture', 'Chairs'],
            ['Furniture', 'Tables'],
            ['Technology', 'Phones'],
        ]);
        expect(grid.cols).toEqual([{ tuple: [], slot: 0 }]);
        expect(grid.rowHeaders).toEqual([
            {
                value: 'Furniture',
                level: 0,
                start: 0,
                span: 2,
                children: [
                    { value: 'Chairs', level: 1, start: 0, span: 1, children: [] },
                    { value: 'Tables', level: 1, start: 1, span: 1, children: [] },
                ],
            },
            {
                value: 'Technology',
                level: 0,
                start: 2,
                span: 1,
                children: [{ value: 'Phones', level: 1, start: 2, span: 1, children: [] }],
            },
        ]);
        // One horizontal Profit axis for every pane, with zero and the negative bar in range
        expect(grid.panes.map((pane) => pane.xAxes)).toEqual([['x:p3'], ['x:p3'], ['x:p3']]);
        expect(grid.axes[0].domain).toEqual([-2, 9]);
    });

    it('Ex 4: YEAR × Region with Show Empty Columns pads missing combinations', () => {
        const { sheet, dataSource } = exampleSheet('ex4');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT year("order_date") AS "d0", "region" AS "d1", SUM("sales") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                `${nullsLast('d0')}, ${nullsLast('d1')}`,
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'YEAR(Order Date) × Region',
                headers: ['YEAR(Order Date) → d0', 'Region → d1 (cross)'],
                axes: [],
            },
            rows: { algebra: 'SUM(Sales)', headers: [], axes: ['SUM(Sales) → m0 @l1'] },
            pages: [],
            layers: ['l1: bar (auto) stacked'],
        });

        // 2023 has no South: the cross still gives it a (empty) pane
        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                [2023, 'East', 1],
                [2024, 'East', 2],
                [2024, 'South', 3],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.cols.map((line) => line.tuple)).toEqual([
            [2023, 'East'],
            [2023, 'South'],
            [2024, 'East'],
            [2024, 'South'],
        ]);
        expect(grid.panes.map((pane) => pane.marks.length)).toEqual([1, 0, 1, 1]);
        expect(grid.colHeaders.map((node) => [node.value, node.span])).toEqual([
            [2023, 2],
            [2024, 2],
        ]);

        // Without Show Empty it's a nest: only the 3 combinations in the data
        const nested = compileOk(
            { ...sheet, options: { ...sheet.options, showEmptyColumns: false } },
            dataSource,
        );
        expect(nested.paneLayout.columns.algebra).toBe('YEAR(Order Date) / Region');
        expect(assemble(nested, rows).cols).toHaveLength(3);
    });

    it('Ex 5: concatenation, MONTH(Order Date) × (SUM(Sales) + SUM(Profit))', () => {
        const { sheet, dataSource } = exampleSheet('ex5');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT CAST(date_trunc(\'month\', "order_date") AS DATE) AS "d0", ' +
                    'SUM("sales") AS "m0", SUM("profit") AS "m1" FROM "dsv_orders" GROUP BY ALL',
                nullsLast('d0'),
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'MONTH(Order Date)',
                headers: [],
                axes: ['MONTH(Order Date) → d0 @l1'],
            },
            rows: {
                algebra: 'SUM(Sales) + SUM(Profit)',
                headers: [],
                axes: ['SUM(Sales) → m0 @l1', 'SUM(Profit) → m1 @l1'],
            },
            pages: [],
            layers: ['l1: line (auto)'],
        });
        // A continuous date is a dimension: it's in the GROUP BY but draws an axis
        expect(result.plan.lod).toEqual(['d0']);

        // 2 × 1 panes: each measure its own row with its own axis, one shared time axis
        const rows = table(
            ['d0', 'm0', 'm1'],
            [
                ['2024-01-01', 100, 10],
                ['2024-02-01', 200, -5],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.rows).toEqual([
            { tuple: [], slot: 0 },
            { tuple: [], slot: 1 },
        ]);
        expect(grid.panes.map((pane) => [pane.yAxes, pane.xAxes, pane.marks])).toEqual([
            [['y:p2'], ['x:p1'], [0, 1]],
            [['y:p3'], ['x:p1'], [0, 1]],
        ]);
        expect(grid.axes.map((axis) => [axis.id, axis.domain])).toEqual([
            ['x:p1', ['2024-01-01', '2024-02-01']],
            ['y:p2', [0, 200]],
            ['y:p3', [-5, 10]],
        ]);
    });

    it('Ex 6: scatter plot, SUM(Sales) × SUM(Profit) with Customer Name on Detail', () => {
        const { sheet, dataSource } = exampleSheet('ex6');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "customer_name" AS "d0", SUM("sales") AS "m0", SUM("profit") AS "m1" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                nullsLast('d0'),
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: { algebra: 'SUM(Sales)', headers: [], axes: ['SUM(Sales) → m0 @l1'] },
            rows: { algebra: 'SUM(Profit)', headers: [], axes: ['SUM(Profit) → m1 @l1'] },
            pages: [],
            layers: ['l1: circle (auto)'],
        });
        // Detail adds to the level of detail, not to the panes
        expect(result.plan.lod).toEqual(['d0']);
        expect(result.paneLayout.layers[0].encodings.detail).toEqual([
            { pill: 'p3', column: 'd0', caption: 'Customer Name', kind: 'discrete' },
        ]);

        // 1 × 1 pane, one dot per customer
        const rows = table(
            ['d0', 'm0', 'm1'],
            [
                ['Anna', 10, 1],
                ['Bram', 20, 2],
                ['Chloé', 30, 3],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.panes).toEqual([
            { row: 0, col: 0, marks: [0, 1, 2], xAxes: ['x:p1'], yAxes: ['y:p2'] },
        ]);

        // Without Detail the level of detail is empty: one dot, the grand total
        const noDetail = compileOk({ ...sheet, layers: [example6Card()] }, dataSource);
        expect(normalizeSql(noDetail.sql)).toBe(
            normalizeSql(
                'WITH marks AS (SELECT SUM("sales") AS "m0", SUM("profit") AS "m1" ' +
                    'FROM "dsv_orders") SELECT * FROM marks',
            ),
        );
    });

    it('Ex 7: small multiples, (Segment / Category) × (Region × SUM(Sales))', () => {
        const { sheet, dataSource } = exampleSheet('ex7');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "region" AS "d0", "segment" AS "d1", "category" AS "d2", ' +
                    'SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL',
                `${nullsLast('d1')}, ${nullsLast('d2')}, ${nullsLast('d0')}`,
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'Region × SUM(Sales)',
                headers: ['Region → d0'],
                axes: ['SUM(Sales) → m0 @l1'],
            },
            rows: {
                algebra: 'Segment / Category',
                headers: ['Segment → d1', 'Category → d2'],
                axes: [],
            },
            pages: [],
            layers: ['l1: bar (auto) stacked'],
        });

        const rows = table(
            ['d0', 'd1', 'd2', 'm0'],
            [
                ['East', 'Consumer', 'Furniture', 5],
                ['West', 'Consumer', 'Furniture', 7],
                ['West', 'Corporate', 'Technology', 9],
            ],
        );
        const grid = assemble(result, rows);
        // 2 row tuples × 2 region columns, each column with its own Sales axis
        expect(grid.rows.map((line) => line.tuple)).toEqual([
            ['Consumer', 'Furniture'],
            ['Corporate', 'Technology'],
        ]);
        expect(grid.cols).toEqual([
            { tuple: ['East'], slot: 0 },
            { tuple: ['West'], slot: 0 },
        ]);
        expect(grid.panes.map((pane) => pane.marks)).toEqual([[0], [1], [], [2]]);
        expect(grid.panes.every((pane) => pane.xAxes[0] === 'x:p2')).toBe(true);
    });

    it('Ex 8: Color adds to the level of detail, not to the panes, and bars stack', () => {
        const { sheet, dataSource } = exampleSheet('ex8');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "category" AS "d0", "segment" AS "d1", SUM("sales") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                `${nullsLast('d0')}, ${nullsLast('d1')}`,
            ),
        );
        // Same grid as Ex 1
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: { algebra: 'Category', headers: ['Category → d0'], axes: [] },
            rows: { algebra: 'SUM(Sales)', headers: [], axes: ['SUM(Sales) → m0 @l1'] },
            pages: [],
            layers: ['l1: bar (auto) stacked'],
        });
        expect(result.paneLayout.layers[0].encodings.color).toEqual({
            pill: 'p3',
            column: 'd1',
            caption: 'Segment',
            kind: 'discrete',
        });

        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                ['Furniture', 'Consumer', 100],
                ['Furniture', 'Corporate', 50],
                ['Technology', 'Consumer', 120],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.panes.map((pane) => pane.marks)).toEqual([[0, 1], [2]]);
        // The axis covers the stack (100 + 50), not the tallest segment
        expect(grid.axes[0].domain).toEqual([0, 150]);

        // Stacking off: the axis covers single marks
        const unstacked = compileOk(
            { ...sheet, options: { ...sheet.options, stack: 'off' } },
            dataSource,
        );
        expect(assemble(unstacked, rows).axes[0].domain).toEqual([0, 120]);
    });

    it('Ex 9: Pages split the marks; the filters wait for #21', () => {
        const { sheet, dataSource } = exampleSheet('ex9');

        // The dimension and measure filter are #21's stages. Until then the sheet reports
        // them instead of showing unfiltered numbers.
        const withFilters = compile(sheet, dataSource);
        expect(withFilters).toEqual({
            ok: false,
            diagnostics: [
                {
                    severity: 'error',
                    message: 'Filters are not supported yet (dimension)',
                    path: ['filters', 0],
                },
                {
                    severity: 'error',
                    message: 'Filters are not supported yet (measure)',
                    path: ['filters', 1],
                },
            ],
        });

        const result = compileOk({ ...sheet, filters: [] }, dataSource);
        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT month("order_date") AS "d0", year("order_date") AS "d1", ' +
                    'SUM("sales") AS "m0" FROM "dsv_orders" GROUP BY ALL',
                // Pages first, so each page's marks sit together
                `${nullsLast('d1')}, ${nullsLast('d0')}`,
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'MONTH(Order Date)',
                headers: ['MONTH(Order Date) → d0'],
                axes: [],
            },
            rows: { algebra: 'SUM(Sales)', headers: [], axes: ['SUM(Sales) → m0 @l1'] },
            pages: ['YEAR(Order Date) → d1'],
            // A date part against a measure is a line, discrete or not (Show Me's rule;
            // vizql.md Ex 9 left this unverified)
            layers: ['l1: line (auto)'],
        });

        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                [1, 2023, 100],
                [2, 2023, 200],
                [2, 2024, 50],
            ],
        );
        const first = assemble(result, rows);
        expect(first.pages).toEqual([[2023], [2024]]);
        expect(first.page).toBe(0);
        expect(first.cols.map((line) => line.tuple)).toEqual([[1], [2]]);

        // Each page has its own headers; the axis stays the same across pages
        const second = assemble(result, rows, { page: 1 });
        expect(second.cols.map((line) => line.tuple)).toEqual([[2]]);
        expect(second.marks).toEqual([{ d0: 2, d1: 2024, m0: 50 }]);
        expect(second.axes[0].domain).toEqual([0, 200]);
    });

    it('Ex 10: heat map, Sub-Category × Region with SUM(Profit) on Color', () => {
        const { sheet, dataSource } = exampleSheet('ex10');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "region" AS "d0", "sub_category" AS "d1", SUM("profit") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                `${nullsLast('d1')}, ${nullsLast('d0')}`,
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: { algebra: 'Region', headers: ['Region → d0'], axes: [] },
            rows: { algebra: 'Sub-Category', headers: ['Sub-Category → d1'], axes: [] },
            pages: [],
            layers: ['l1: square'],
        });
        expect(result.paneLayout.layers[0].encodings.color?.kind).toBe('continuous');

        // A continuous measure on Color doesn't split marks
        expect(result.plan.lod).toEqual(['d0', 'd1']);

        // The Automatic rule picks the same square for O × O with a continuous Color
        const automatic = compileOk(
            { ...sheet, layers: [{ ...sheet.layers[0], markType: 'auto' }] },
            dataSource,
        );
        expect(automatic.paneLayout.layers[0].markType).toBe('square');

        const rows = table(
            ['d0', 'd1', 'm0'],
            [
                ['East', 'Chairs', 4],
                ['West', 'Chairs', -3],
                ['East', 'Phones', 8],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.rows.map((line) => line.tuple)).toEqual([['Chairs'], ['Phones']]);
        expect(grid.cols.map((line) => line.tuple)).toEqual([['East'], ['West']]);
        expect(grid.panes.map((pane) => pane.marks)).toEqual([[0], [1], [2], []]);
    });

    it('Ex 11: dual axis puts two layers in one pane', () => {
        const { sheet, dataSource } = exampleSheet('ex11');
        const result = compileOk(sheet, dataSource);

        // Same single query as Ex 5
        expect(normalizeSql(result.sql)).toBe(
            normalizeSql(compileOk(exampleSheet('ex5').sheet, dataSource).sql),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'MONTH(Order Date)',
                headers: [],
                axes: ['MONTH(Order Date) → d0 @l1'],
            },
            rows: {
                algebra: 'dual(SUM(Sales), SUM(Profit))',
                headers: [],
                axes: ['SUM(Sales) → m0 @l1 & SUM(Profit) → m1 @l2'],
            },
            pages: [],
            layers: ['l1: bar stacked', 'l2: line'],
        });
        expect(result.plan.algebra.y).toEqual({
            op: 'layer',
            terms: [
                { op: 'field', pill: 'p2', type: 'Q', caption: 'SUM(Sales)' },
                { op: 'field', pill: 'p3', type: 'Q', caption: 'SUM(Profit)' },
            ],
        });

        // 1 × 1 pane, Sales axis on the left, Profit on the right
        const rows = table(
            ['d0', 'm0', 'm1'],
            [
                ['2024-01-01', 100, 10],
                ['2024-02-01', 200, -5],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.panes).toEqual([
            { row: 0, col: 0, marks: [0, 1], xAxes: ['x:p1'], yAxes: ['y:p2', 'y:p3'] },
        ]);
        expect(grid.axes.map((axis) => [axis.id, axis.side, axis.domain])).toEqual([
            ['x:p1', 'primary', ['2024-01-01', '2024-02-01']],
            ['y:p2', 'primary', [0, 200]],
            ['y:p3', 'secondary', [-5, 10]],
        ]);

        // Synchronized axes share one range
        const synced = compileOk(
            {
                ...sheet,
                rows: [sheet.rows[0], { ...sheet.rows[1], dualAxis: { synchronized: true } }],
            },
            dataSource,
        );
        const syncedGrid = assemble(synced, rows);
        expect(syncedGrid.axes.slice(1).map((axis) => axis.domain)).toEqual([
            [-5, 200],
            [-5, 200],
        ]);
    });

    it('Ex 12: histogram, a binned measure is a discrete dimension', () => {
        const { sheet, dataSource } = exampleSheet('ex12');
        const result = compileOk(sheet, dataSource);

        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT FLOOR("sales" / 100) * 100 AS "d0", COUNT("sales") AS "m0" ' +
                    'FROM "dsv_orders" GROUP BY ALL',
                nullsLast('d0'),
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: { algebra: 'Sales (bin)', headers: ['Sales (bin) → d0'], axes: [] },
            rows: { algebra: 'CNT(Sales)', headers: [], axes: ['CNT(Sales) → m0 @l1'] },
            pages: [],
            layers: ['l1: bar (auto) stacked'],
        });
        expect(result.plan.columns.map((column) => [column.name, column.dataType])).toEqual([
            ['d0', 'float'],
            ['m0', 'integer'],
        ]);

        // Bins sort by number, not as text
        const rows = table(
            ['d0', 'm0'],
            [
                [1000, 1],
                [0, 23],
                [200, 4],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.cols.map((line) => line.tuple)).toEqual([[0], [200], [1000]]);
    });

    it('Ex 13: Measure Names on Columns, Measure Values on Label', () => {
        const { sheet, dataSource } = exampleSheet('ex13');
        const result = compileOk(sheet, dataSource);

        // One query with every measure; the unpivot happens after it
        expect(normalizeSql(result.sql)).toBe(
            marksQuery(
                'SELECT "region" AS "d0", SUM("sales") AS "m0", SUM("profit") AS "m1", ' +
                    // Quantity is an integer: its sum is cast down from DuckDB's HUGEINT
                    'CAST(SUM("quantity") AS BIGINT) AS "m2" FROM "dsv_orders" GROUP BY ALL',
                nullsLast('d0'),
            ),
        );
        expect(describeLayout(result.paneLayout)).toEqual({
            columns: {
                algebra: 'Measure Names',
                headers: ['Measure Names → $measure_names'],
                axes: [],
            },
            rows: { algebra: 'Region', headers: ['Region → d0'], axes: [] },
            pages: [],
            layers: ['l1: text (auto)'],
        });
        const members = [
            { pill: 'p4', column: 'm0', caption: 'SUM(Sales)' },
            { pill: 'p5', column: 'm1', caption: 'SUM(Profit)' },
            { pill: 'p6', column: 'm2', caption: 'SUM(Quantity)' },
        ];
        expect(result.paneLayout.measureValues).toEqual(members);
        expect(result.plan.post).toEqual([{ kind: 'unpivotMeasureValues', measures: members }]);
        expect(result.paneLayout.columns.headers[0].members).toEqual(['p4', 'p5', 'p6']);

        // 2 regions × 3 measures: a 2 × 3 crosstab, columns in Measure Values order
        const rows = table(
            ['d0', 'm0', 'm1', 'm2'],
            [
                ['East', 100, 10, 3],
                ['West', 200, -20, 5],
            ],
        );
        const grid = assemble(result, rows);
        expect(grid.rows.map((line) => line.tuple)).toEqual([['East'], ['West']]);
        expect(grid.cols.map((line) => line.tuple)).toEqual([['p4'], ['p5'], ['p6']]);
        expect(grid.panes.map((pane) => grid.marks[pane.marks[0]].$measure_values)).toEqual([
            100, 10, 3, 200, -20, 5,
        ]);
    });
});

// The Ex 6 Marks card without Customer Name on Detail
function example6Card() {
    return {
        id: 'l1',
        markType: 'auto' as const,
        encodings: { label: [], detail: [], tooltip: [] },
    };
}

describe('the examples as a whole', () => {
    it('compile every example except Ex 9 (filters, #21) without diagnostics', () => {
        for (const { id, workbook } of chartExamples) {
            const result = compile(workbook.sheets[0], workbook.dataSources[0]);
            expect(result.ok, id).toBe(id !== 'ex9');
            if (result.ok) expect(result.diagnostics, id).toEqual([]);
        }
    });

    it('compile is pure: same input, same output, input untouched', () => {
        for (const { workbook } of chartExamples) {
            const before = JSON.stringify(workbook);
            const first = compile(workbook.sheets[0], workbook.dataSources[0]);
            const second = compile(workbook.sheets[0], workbook.dataSources[0]);
            expect(second).toEqual(first);
            expect(JSON.stringify(workbook)).toBe(before);
        }
    });
});
