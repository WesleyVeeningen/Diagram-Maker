import type { Encodings, MarksLayer, Pill } from '../spec/index.ts';
import { autoMarkType } from './autoMark.ts';
import { blankSheet, fields } from './fixtures.ts';

const region: Pill = { id: 'p1', field: 'region' };
const category: Pill = { id: 'p2', field: 'category' };
const sales: Pill = { id: 'p3', field: 'sales', aggregation: 'sum' };
const profit: Pill = { id: 'p4', field: 'profit', aggregation: 'sum' };
const yearPart: Pill = { id: 'p5', field: 'order_date', date: { mode: 'part', part: 'year' } };
const month: Pill = { id: 'p6', field: 'order_date', date: { mode: 'trunc', level: 'month' } };
const longitude: Pill = { id: 'p7', field: 'longitude', aggregation: 'avg' };
const latitude: Pill = { id: 'p8', field: 'latitude', aggregation: 'avg' };

// The first Marks card with these encodings
function cardWith(encodings: Partial<Encodings>): MarksLayer[] {
    return [
        {
            id: 'l1',
            markType: 'auto',
            encodings: { label: [], detail: [], tooltip: [], ...encodings },
        },
    ];
}

describe('autoMarkType', () => {
    it('rule 1: longitude × latitude with a state on the card is a filled map', () => {
        const sheet = blankSheet({
            columns: [longitude],
            rows: [latitude],
            layers: cardWith({ detail: [{ id: 'p9', field: 'state' }] }),
        });
        expect(autoMarkType(sheet, fields)).toBe('map');
    });

    it('rule 1: longitude × latitude with a city (a point) draws circles', () => {
        const sheet = blankSheet({
            columns: [longitude],
            rows: [latitude],
            layers: cardWith({ detail: [{ id: 'p9', field: 'city' }] }),
        });
        expect(autoMarkType(sheet, fields)).toBe('circle');
    });

    it('rule 2: a continuous date against a measure is a line', () => {
        const sheet = blankSheet({ columns: [month], rows: [sales] });
        expect(autoMarkType(sheet, fields)).toBe('line');
    });

    it('rule 2: a discrete date part against a measure is a line too, either way round', () => {
        const sheet = blankSheet({ columns: [sales], rows: [yearPart] });
        expect(autoMarkType(sheet, fields)).toBe('line');
    });

    it('rule 3: measure × measure draws circles', () => {
        const sheet = blankSheet({ columns: [sales], rows: [profit] });
        expect(autoMarkType(sheet, fields)).toBe('circle');
    });

    it('rule 4: a dimension against a measure is a bar', () => {
        expect(autoMarkType(blankSheet({ rows: [region], columns: [sales] }), fields)).toBe('bar');
        // A measure alone draws one bar
        expect(autoMarkType(blankSheet({ columns: [sales] }), fields)).toBe('bar');
    });

    it('rule 4 uses the innermost pill: Region / Sales on Columns, Category on Rows', () => {
        const sheet = blankSheet({ columns: [region, sales], rows: [category] });
        expect(autoMarkType(sheet, fields)).toBe('bar');
    });

    it('rule 5: headers only with a measure on Color is a square (heat map)', () => {
        const sheet = blankSheet({
            rows: [region],
            columns: [category],
            layers: cardWith({ color: sales }),
        });
        expect(autoMarkType(sheet, fields)).toBe('square');
    });

    it('rule 6: headers only is text, and so is an empty sheet', () => {
        const sheet = blankSheet({
            rows: [region],
            columns: [category],
            layers: cardWith({ label: [sales], color: { id: 'p9', field: 'segment' } }),
        });
        expect(autoMarkType(sheet, fields)).toBe('text');
        expect(autoMarkType(blankSheet(), fields)).toBe('text');
    });

    it('a per-measure card is drawn against its own measure', () => {
        // Columns: month · Rows: Sales, Region. The Sales card sees month × Sales.
        const sheet = blankSheet({
            columns: [month],
            rows: [sales, region],
            layers: [
                ...cardWith({}),
                {
                    id: 'l2',
                    pillId: 'p3',
                    markType: 'auto',
                    encodings: { label: [], detail: [], tooltip: [] },
                },
            ],
        });
        expect(autoMarkType(sheet, fields)).toBe('bar');
        expect(autoMarkType(sheet, fields, 'l2')).toBe('line');
    });
});
