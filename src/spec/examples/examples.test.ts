import { migrate } from '../migrate.ts';
import { expectValid } from '../testing.ts';
import { workbookSchema } from '../workbook.ts';
import { examples } from './index.ts';

describe('example specs', () => {
    it('cover every worked example in vizql.md §5 plus a dashboard', () => {
        expect(examples.map((e) => e.id)).toEqual([
            'ex1',
            'ex2',
            'ex3',
            'ex4',
            'ex5',
            'ex6',
            'ex7',
            'ex8',
            'ex9',
            'ex10',
            'ex11',
            'ex12',
            'ex13',
            'dashboard',
        ]);
    });

    it.each(examples.map((e) => [e.id, e] as const))(
        '%s passes the schema and validate()',
        (_id, example) => {
            expectValid(example.workbook);
        },
    );

    it.each(examples.map((e) => [e.id, e] as const))(
        '%s survives a JSON round trip',
        (_id, example) => {
            const reopened = migrate(JSON.parse(JSON.stringify(example.workbook)));
            expect(reopened).toEqual(example.workbook);
        },
    );

    it('only uses real columns of fixtures/orders.csv', () => {
        const columns =
            'order_id,order_date,ship_date,customer_name,region,state,city,category,sub_category,segment,product,sales,quantity,discount,profit'.split(
                ',',
            );
        for (const example of examples) {
            for (const field of example.workbook.dataSources[0].fields) {
                if (field.source === 'column') expect(columns).toContain(field.column);
            }
        }
    });

    it('matches the shelves of the recon examples', () => {
        const byId = Object.fromEntries(examples.map((e) => [e.id, e.workbook.sheets[0]]));
        // Ex 7: Region × SUM(Sales) on Columns, Segment / Category on Rows
        expect(byId.ex7.columns.map((p) => p.field)).toEqual(['region', 'sales']);
        expect(byId.ex7.rows.map((p) => p.field)).toEqual(['segment', 'category']);
        // Ex 8: Color adds LOD, not panes
        expect(byId.ex8.layers[0].encodings.color?.field).toBe('segment');
        // Ex 10: forced Square mark
        expect(byId.ex10.layers[0].markType).toBe('square');
        // Ex 11: Profit is layered on Sales with its own line card
        expect(byId.ex11.rows[1].dualAxis).toBeDefined();
        expect(byId.ex11.layers[1]).toMatchObject({ pillId: 'p3', markType: 'line' });
        // Ex 12: COUNT of Sales by a size-100 bin
        expect(byId.ex12.rows[0].aggregation).toBe('count');
    });

    it('the schema rejects an example with a typo in a key', () => {
        const broken = structuredClone(examples[0].workbook) as unknown as {
            sheets: { rows: Record<string, unknown>[] }[];
        };
        broken.sheets[0].rows[0].aggregaton = 'sum';
        expect(workbookSchema.safeParse(broken).success).toBe(false);
    });
});
