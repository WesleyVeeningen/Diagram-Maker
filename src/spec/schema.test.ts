import { dashboardSchema } from './dashboard.ts';
import { filterSchema } from './filters.ts';
import { pillSchema } from './sheet.ts';
import { blankWorkbook } from './testing.ts';
import { workbookSchema } from './workbook.ts';

describe('zod schemas', () => {
    it('accept a blank workbook and refuse other versions', () => {
        expect(workbookSchema.safeParse(blankWorkbook()).success).toBe(true);
        expect(workbookSchema.safeParse({ ...blankWorkbook(), version: 2 }).success).toBe(false);
    });

    it('refuse unknown keys, so typos and crafted extras fail loudly', () => {
        expect(pillSchema.safeParse({ id: 'p1', field: 'sales', colour: 'red' }).success).toBe(
            false,
        );
        expect(workbookSchema.safeParse({ ...blankWorkbook(), extra: true }).success).toBe(false);
    });

    it('refuse empty ids and non-finite numbers', () => {
        expect(pillSchema.safeParse({ id: '', field: 'sales' }).success).toBe(false);
        const filter = (min: number) => ({
            id: 'f1',
            field: 'sales',
            stage: 'measure',
            aggregation: 'sum',
            condition: { kind: 'range', min, includeNull: false },
        });
        expect(filterSchema.safeParse(filter(10)).success).toBe(true);
        expect(filterSchema.safeParse(filter(Infinity)).success).toBe(false);
    });

    it('tell union members apart by their kind', () => {
        const base = { id: 'f1', field: 'region', stage: 'dimension' };
        expect(
            filterSchema.safeParse({
                ...base,
                condition: { kind: 'list', values: [null], exclude: false },
            }).success,
        ).toBe(true);
        // A list condition with wildcard keys is neither
        expect(
            filterSchema.safeParse({ ...base, condition: { kind: 'list', pattern: 'W' } }).success,
        ).toBe(false);
        expect(filterSchema.safeParse({ ...base, condition: { kind: 'nope' } }).success).toBe(
            false,
        );
    });

    it('parse nested layout containers', () => {
        const dashboard = {
            id: 'd1',
            name: 'D',
            size: { mode: 'automatic' },
            root: {
                id: 'n1',
                type: 'container',
                direction: 'vertical',
                distributeEvenly: false,
                children: [
                    {
                        id: 'n2',
                        type: 'container',
                        direction: 'horizontal',
                        distributeEvenly: true,
                        children: [{ id: 'n3', type: 'item', item: { kind: 'blank' } }],
                    },
                ],
            },
            floating: [],
            actions: [],
        };
        expect(dashboardSchema.safeParse(dashboard).success).toBe(true);
        const broken = structuredClone(dashboard);
        (broken.root.children[0].children[0] as { item: object }).item = { kind: 'video' };
        expect(dashboardSchema.safeParse(broken).success).toBe(false);
    });
});
