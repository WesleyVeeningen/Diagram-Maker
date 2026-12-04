// @vitest-environment node
// Every LOD example of docs/recon/calculations.md (#4), compiled with compile() and run in
// DuckDB on the sample tables of §0. The expected numbers are the ones the recon works out
// by hand (§2.1, §4.2–4.4, §8, §9), not anything this code computed.
import { runPostSteps } from '../../compiler/assemble.ts';
import type { Field, Filter, Sheet } from '../../spec/index.ts';
import {
    calc,
    compileSheet,
    dim,
    listFilter,
    measure,
    openSamples,
    ordersSource,
    rounded,
    salesSource,
    sheetOn,
    withCalcs,
} from './testing.ts';

let db: Awaited<ReturnType<typeof openSamples>>;

beforeAll(async () => {
    db = await openSamples();
});

afterAll(() => db?.close());

const agg = { defaultAggregation: 'agg' } as const;
const dimension = { role: 'dimension', kind: 'discrete', defaultAggregation: 'countd' } as const;

function run(source: { id: string; fields: Field[] }, parts: Partial<Sheet>) {
    const dataSource = source as typeof salesSource;
    const { sql } = compileSheet(sheetOn(dataSource, parts), dataSource);
    return rounded(db.run(sql));
}

describe('§4.2 FIXED', () => {
    const source = withCalcs(
        salesSource,
        calc('region_total', 'Region Total', '{ FIXED [Region] : SUM([Sales]) }'),
        calc('share', 'Share', 'SUM([Sales]) / MIN([Region Total])', agg),
    );

    it('% of region total, at Region × Category', () => {
        const rows = run(source, {
            rows: [dim('p1', 'region'), dim('p2', 'category')],
            columns: [
                measure('p3', 'sales', 'sum'),
                measure('p4', 'region_total', 'min'),
                measure('p5', 'share', 'agg'),
            ],
        });
        expect(rows).toEqual([
            { d0: 'East', d1: 'Furniture', m0: 250, m1: 700, m2: 0.3571 },
            { d0: 'East', d1: 'Tech', m0: 450, m1: 700, m2: 0.6429 },
            { d0: 'West', d1: 'Furniture', m0: 200, m1: 720, m2: 0.2778 },
            { d0: 'West', d1: 'Tech', m0: 520, m1: 720, m2: 0.7222 },
        ]);
    });

    it('the pitfall: SUM of the FIXED result adds it once per row', () => {
        const rows = run(source, {
            rows: [dim('p1', 'category')],
            columns: [measure('p2', 'region_total', 'sum')],
        });
        expect(rows).toEqual([
            { d0: 'Furniture', m0: 2840 },
            { d0: 'Tech', m0: 2840 },
        ]);
    });

    describe('cohort: First Year = { FIXED [Customer] : MIN([Year]) }', () => {
        const cohorts = withCalcs(
            ordersSource,
            calc('first_year', 'First Year', '{ FIXED [Customer] : MIN([Year]) }', {
                dataType: 'integer',
                ...dimension,
            }),
        );

        it('gives every customer their first year', () => {
            const rows = run(cohorts, { rows: [dim('p1', 'customer'), dim('p2', 'first_year')] });
            expect(rows).toEqual([
                { d0: 'Ann', d1: 2023 },
                { d0: 'Bob', d1: 2024 },
                { d0: 'Cid', d1: 2023 },
                { d0: 'Dee', d1: 2024 },
            ]);
        });

        it('is a dimension: First Year × Year by SUM(Sales)', () => {
            const rows = run(cohorts, {
                rows: [dim('p1', 'first_year')],
                columns: [dim('p2', 'year'), measure('p3', 'sales', 'sum')],
            });
            // Columns come first in the query: d0 is Year, d1 First Year
            expect(rows).toEqual([
                { d0: 2023, d1: 2023, m0: 250 },
                { d0: 2024, d1: 2023, m0: 200 },
                { d0: 2024, d1: 2024, m0: 270 },
            ]);
        });

        it('COUNTD(Customer) by First Year', () => {
            const rows = run(cohorts, {
                rows: [dim('p1', 'first_year')],
                columns: [measure('p2', 'customer', 'countd')],
            });
            expect(rows).toEqual([
                { d0: 2023, m0: 2 },
                { d0: 2024, m0: 2 },
            ]);
        });
    });

    it('table-scoped { SUM([Sales]) } is the grand total on every row', () => {
        const grand = withCalcs(
            salesSource,
            calc('grand', 'Grand Total', '{ SUM([Sales]) }'),
            calc('of_total', 'Share of Total', 'SUM([Sales]) / MIN({ SUM([Sales]) })', agg),
        );
        const rows = run(grand, {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'grand', 'min'), measure('p3', 'of_total', 'agg')],
        });
        expect(rows).toEqual([
            { d0: 'East', m0: 1420, m1: 0.493 },
            { d0: 'West', m0: 1420, m1: 0.507 },
        ]);
    });

    it('row-level use: [Sales] / { FIXED [Region] : SUM([Sales]) }', () => {
        const rowShare = withCalcs(
            salesSource,
            calc('row_share', 'Row Share', '[Sales] / { FIXED [Region] : SUM([Sales]) }'),
        );
        // One mark per row: row 1 is 100 / 700
        const rows = run(rowShare, {
            rows: [dim('p1', 'region'), dim('p2', 'category'), dim('p3', 'year')],
            columns: [measure('p4', 'row_share', 'sum')],
        });
        expect(rows[0]).toEqual({ d0: 'East', d1: 'Furniture', d2: 2023, m0: 0.1429 });
        expect(rows.map((row) => row.m0)).toEqual([
            0.1429, 0.2143, 0.2857, 0.3571, 0.1111, 0.1667, 0.4167, 0.3056,
        ]);

        // The shares of a region add up to 1
        const byRegion = run(rowShare, {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'row_share', 'sum')],
        });
        expect(byRegion).toEqual([
            { d0: 'East', m0: 1 },
            { d0: 'West', m0: 1 },
        ]);
    });
});

describe('§4.3 INCLUDE and EXCLUDE', () => {
    const source = withCalcs(
        salesSource,
        calc('avg_category', 'Avg Category', 'AVG({ INCLUDE [Category] : SUM([Sales]) })', agg),
        calc('region_view', 'Region Total (view)', '{ EXCLUDE [Year] : SUM([Sales]) }'),
        calc(
            'of_region',
            'Share of region',
            'SUM([Sales]) / SUM({ EXCLUDE [Year] : SUM([Sales]) })',
            agg,
        ),
        calc('without_category', 'Without Category', '{ EXCLUDE [Category] : SUM([Sales]) }'),
    );

    it('INCLUDE: the average Category total per Region, next to the row-level AVG', () => {
        const rows = run(source, {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'avg_category', 'agg'), measure('p3', 'sales', 'avg')],
        });
        expect(rows).toEqual([
            { d0: 'East', m0: 350, m1: 175 },
            { d0: 'West', m0: 360, m1: 180 },
        ]);
    });

    it('INCLUDE of a dim already in the view adds nothing (§9: drilled down to Category)', () => {
        const rows = run(source, {
            rows: [dim('p1', 'region'), dim('p2', 'category')],
            columns: [measure('p3', 'avg_category', 'agg')],
        });
        expect(rows.map((row) => row.m0)).toEqual([250, 450, 200, 520]);
    });

    it('EXCLUDE: the region total beside the yearly value, and the share of it', () => {
        const rows = run(source, {
            rows: [dim('p1', 'region'), dim('p2', 'year')],
            columns: [
                measure('p3', 'sales', 'sum'),
                measure('p4', 'region_view', 'sum'),
                measure('p5', 'of_region', 'agg'),
            ],
        });
        expect(rows).toEqual([
            { d0: 'East', d1: 2023, m0: 300, m1: 700, m2: 0.4286 },
            { d0: 'East', d1: 2024, m0: 400, m1: 700, m2: 0.5714 },
            { d0: 'West', d1: 2023, m0: 380, m1: 720, m2: 0.5278 },
            { d0: 'West', d1: 2024, m0: 340, m1: 720, m2: 0.4722 },
        ]);
    });

    it('EXCLUDE: SUM, AVG, MIN and MAX of it all give the one value the mark gets', () => {
        const rows = run(source, {
            rows: [dim('p1', 'region'), dim('p2', 'year')],
            columns: (['sum', 'avg', 'min', 'max'] as const).map((how, i) =>
                measure(`m${i}`, 'region_view', how),
            ),
        });
        for (const row of rows) {
            const value = row.d0 === 'East' ? 700 : 720;
            expect([row.m0, row.m1, row.m2, row.m3]).toEqual([value, value, value, value]);
        }
    });

    it("EXCLUDE of a dim that isn't in the view does nothing", () => {
        const rows = run(source, {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'without_category', 'sum'), measure('p3', 'sales', 'sum')],
        });
        expect(rows).toEqual([
            { d0: 'East', m0: 700, m1: 700 },
            { d0: 'West', m0: 720, m1: 720 },
        ]);
    });
});

describe('§2.1 rule 9: nested LODs', () => {
    const source = withCalcs(
        salesSource,
        calc('nested', 'Nested', '{ FIXED [Region] : AVG({ INCLUDE [Category] : SUM([Sales]) }) }'),
    );

    it('{FIXED [Region] : AVG({INCLUDE [Category] : SUM([Sales])})} is 350 and 360', () => {
        const rows = run(source, {
            rows: [dim('p1', 'region')],
            columns: [measure('p2', 'nested', 'min')],
        });
        expect(rows).toEqual([
            { d0: 'East', m0: 350 },
            { d0: 'West', m0: 360 },
        ]);
    });

    it('is row-level, so it can be averaged over another view: (350·4 + 360·4) / 8', () => {
        const rows = run(source, {
            rows: [dim('p1', 'category')],
            columns: [measure('p2', 'nested', 'avg')],
        });
        expect(rows).toEqual([
            { d0: 'Furniture', m0: 355 },
            { d0: 'Tech', m0: 355 },
        ]);
    });
});

describe('§4.4 LOD and filters: Category = Tech, view by Region', () => {
    const source = withCalcs(
        salesSource,
        calc('fixed_region', 'Fixed Region', '{ FIXED [Region] : SUM([Sales]) }'),
        calc('exclude_category', 'Exclude Category', '{ EXCLUDE [Category] : SUM([Sales]) }'),
    );
    const view = {
        rows: [dim('p1', 'region')],
        columns: [
            measure('p2', 'sales', 'sum'),
            measure('p3', 'fixed_region', 'min'),
            measure('p4', 'exclude_category', 'sum'),
        ],
    };
    const tech = (stage: Filter['stage']) => [listFilter('f1', 'category', stage, ['Tech'])];

    it('as a dimension filter: FIXED ignores it, EXCLUDE respects it', () => {
        expect(run(source, { ...view, filters: tech('dimension') })).toEqual([
            { d0: 'East', m0: 450, m1: 700, m2: 450 },
            { d0: 'West', m0: 520, m1: 720, m2: 520 },
        ]);
    });

    it('as a context filter: both respect it', () => {
        expect(run(source, { ...view, filters: tech('context') })).toEqual([
            { d0: 'East', m0: 450, m1: 450, m2: 450 },
            { d0: 'West', m0: 520, m1: 520, m2: 520 },
        ]);
    });

    // The table calc runs on the marks the Tech filter left, either way:
    // 450 / 970 = 46.39% and 520 / 970 = 53.61%
    it.each(['dimension', 'context'] as const)(
        'SUM([Sales]) / TOTAL(SUM([Sales])), Table (down), as a %s filter',
        (stage) => {
            const share = calc('share', 'Share', 'SUM([Sales]) / TOTAL(SUM([Sales]))', agg);
            const sheet = sheetOn(withCalcs(source, share), {
                rows: [dim('p1', 'region')],
                columns: [
                    {
                        ...measure('p2', 'share', 'agg'),
                        tableCalc: { compute: { using: 'tableDown' } },
                    },
                ],
                filters: tech(stage),
            });
            const { sql, plan } = compileSheet(sheet, withCalcs(source, share));
            const marks = rounded(runPostSteps(plan.post, db.run(sql)));
            expect(marks.map((mark) => [mark.d0, mark.$tc_p2])).toEqual([
                ['East', 0.4639],
                ['West', 0.5361],
            ]);
        },
    );
});

describe('§8 a bin of a FIXED result: customers by total sales', () => {
    it('puts Dee, Ann, Bob and Cid in bins 0, 100, 200 and 300', () => {
        const source = withCalcs(
            ordersSource,
            calc('customer_sales', 'Customer Sales', '{ FIXED [Customer] : SUM([Sales]) }'),
        );
        source.fields.push({
            id: 'customer_sales_bin',
            name: 'Customer Sales (bin)',
            source: 'bin',
            of: 'customer_sales',
            size: 100,
            dataType: 'float',
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
        const rows = run(source, {
            rows: [dim('p1', 'customer_sales_bin'), dim('p2', 'customer')],
            columns: [measure('p3', 'order', 'countd')],
        });
        expect(rows).toEqual([
            { d0: 0, d1: 'Dee', m0: 1 },
            { d0: 100, d1: 'Ann', m0: 2 },
            { d0: 200, d1: 'Bob', m0: 1 },
            { d0: 300, d1: 'Cid', m0: 2 },
        ]);
    });
});
