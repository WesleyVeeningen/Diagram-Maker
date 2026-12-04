import { MEASURE_NAMES } from '../resolve.ts';
import { blankWorkbook, expectValid, sheetOf } from '../testing.ts';
import type { TableCalc } from '../tableCalc.ts';
import type { Workbook } from '../workbook.ts';
import {
    setAggregation,
    setDateOption,
    setDualAxis,
    setHiddenValues,
    setPillRole,
    setSort,
    setTableCalc,
    toggleDiscreteContinuous,
} from './pills.ts';
import { addFieldToShelf } from './shelves.ts';

// Columns Region (p1), YEAR(Order Date) (p2) · Rows SUM(Sales) (p3), SUM(Profit) (p4)
function workbook(): Workbook {
    let wb = blankWorkbook();
    wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'columns' });
    wb = addFieldToShelf(wb, 'sheet1', 'order_date', { shelf: 'columns' });
    wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'rows' });
    wb = addFieldToShelf(wb, 'sheet1', 'profit', { shelf: 'rows' });
    return wb;
}

const pill = (wb: Workbook, id: string) =>
    [...sheetOf(wb).columns, ...sheetOf(wb).rows].find((p) => p.id === id);

describe('setAggregation', () => {
    it('changes the aggregation of a measure', () => {
        const wb = setAggregation(workbook(), 'sheet1', 'p3', 'avg');
        expect(pill(wb, 'p3')).toEqual({ id: 'p3', field: 'sales', aggregation: 'avg' });
        expectValid(wb);
    });

    it('turns a dimension into a measure', () => {
        const wb = setAggregation(workbook(), 'sheet1', 'p1', 'countd');
        expect(pill(wb, 'p1')).toEqual({
            id: 'p1',
            field: 'region',
            role: 'measure',
            aggregation: 'countd',
        });
        expectValid(wb);
    });

    it('drops the date option when a date becomes a measure', () => {
        const wb = setAggregation(workbook(), 'sheet1', 'p2', 'max');
        expect(pill(wb, 'p2')).toEqual({
            id: 'p2',
            field: 'order_date',
            role: 'measure',
            aggregation: 'max',
        });
    });

    it('returns the same workbook when nothing changes', () => {
        const wb = workbook();
        expect(setAggregation(wb, 'sheet1', 'p3', 'sum')).toBe(wb);
    });

    it('refuses Measure Names and unknown pills', () => {
        const wb = addFieldToShelf(workbook(), 'sheet1', MEASURE_NAMES, { shelf: 'pages' });
        expect(() => setAggregation(wb, 'sheet1', 'p5', 'sum')).toThrow('Measure Names');
        expect(() => setAggregation(wb, 'sheet1', 'nope', 'sum')).toThrow('Unknown pill');
    });
});

describe('setPillRole', () => {
    it('converts a measure to a dimension and back', () => {
        let wb = setTableCalc(workbook(), 'sheet1', 'p3', {
            quick: { type: 'percentOfTotal' },
            compute: { using: 'tableAcross' },
        });
        wb = setPillRole(wb, 'sheet1', 'p3', 'dimension');
        // Measure-only settings go, the pill becomes a discrete dimension by default
        expect(pill(wb, 'p3')).toEqual({ id: 'p3', field: 'sales', role: 'dimension' });
        wb = setPillRole(wb, 'sheet1', 'p3', 'measure');
        expect(pill(wb, 'p3')).toEqual({ id: 'p3', field: 'sales', aggregation: 'sum' });
    });

    it('gives a date dimension the YEAR part again', () => {
        let wb = setAggregation(workbook(), 'sheet1', 'p2', 'max');
        wb = setPillRole(wb, 'sheet1', 'p2', 'dimension');
        expect(pill(wb, 'p2')).toEqual({
            id: 'p2',
            field: 'order_date',
            date: { mode: 'part', part: 'year' },
        });
    });

    it('returns the same workbook when the role is already right', () => {
        const wb = workbook();
        expect(setPillRole(wb, 'sheet1', 'p1', 'dimension')).toBe(wb);
    });
});

describe('toggleDiscreteContinuous', () => {
    it('makes a measure discrete and back', () => {
        let wb = toggleDiscreteContinuous(workbook(), 'sheet1', 'p3');
        expect(pill(wb, 'p3')?.kind).toBe('discrete');
        wb = toggleDiscreteContinuous(wb, 'sheet1', 'p3');
        expect(pill(wb, 'p3')).toEqual({ id: 'p3', field: 'sales', aggregation: 'sum' });
    });

    it('switches a date between part and truncation at the same level', () => {
        let wb = toggleDiscreteContinuous(workbook(), 'sheet1', 'p2');
        expect(pill(wb, 'p2')).toEqual({
            id: 'p2',
            field: 'order_date',
            date: { mode: 'trunc', level: 'year' },
        });
        wb = toggleDiscreteContinuous(wb, 'sheet1', 'p2');
        expect(pill(wb, 'p2')).toEqual({
            id: 'p2',
            field: 'order_date',
            date: { mode: 'part', part: 'year' },
        });
        expectValid(wb);
    });

    it('flips only the kind for weekday, which has no truncation', () => {
        let wb = setDateOption(workbook(), 'sheet1', 'p2', { mode: 'part', part: 'weekday' });
        wb = toggleDiscreteContinuous(wb, 'sheet1', 'p2');
        expect(pill(wb, 'p2')).toEqual({
            id: 'p2',
            field: 'order_date',
            date: { mode: 'part', part: 'weekday' },
            kind: 'continuous',
        });
    });

    it('makes a number dimension continuous', () => {
        let wb = setPillRole(workbook(), 'sheet1', 'p3', 'dimension');
        wb = toggleDiscreteContinuous(wb, 'sheet1', 'p3');
        expect(pill(wb, 'p3')).toEqual({
            id: 'p3',
            field: 'sales',
            role: 'dimension',
            kind: 'continuous',
        });
        expectValid(wb);
    });

    it('refuses to make text continuous, unless it is counted', () => {
        expect(() => toggleDiscreteContinuous(workbook(), 'sheet1', 'p1')).toThrow(
            'only be discrete',
        );
        let counted = setAggregation(workbook(), 'sheet1', 'p1', 'count');
        counted = toggleDiscreteContinuous(counted, 'sheet1', 'p1');
        expect(pill(counted, 'p1')?.kind).toBe('discrete');
    });
});

describe('setDateOption', () => {
    it('sets the date part or truncation and clears a kind override', () => {
        let wb = toggleDiscreteContinuous(
            setDateOption(workbook(), 'sheet1', 'p2', { mode: 'part', part: 'weekday' }),
            'sheet1',
            'p2',
        );
        wb = setDateOption(wb, 'sheet1', 'p2', { mode: 'trunc', level: 'month' });
        expect(pill(wb, 'p2')).toEqual({
            id: 'p2',
            field: 'order_date',
            date: { mode: 'trunc', level: 'month' },
        });
        expect(setDateOption(wb, 'sheet1', 'p2', { mode: 'trunc', level: 'month' })).toBe(wb);
    });

    it('refuses fields that are not dates', () => {
        expect(() => setDateOption(workbook(), 'sheet1', 'p1', { mode: 'exact' })).toThrow(
            'not a date',
        );
    });
});

describe('setSort', () => {
    it('sets and clears a sort', () => {
        const sort = {
            by: 'field',
            field: 'sales',
            aggregation: 'sum',
            direction: 'desc',
        } as const;
        let wb = setSort(workbook(), 'sheet1', 'p1', sort);
        expect(pill(wb, 'p1')?.sort).toEqual(sort);
        expectValid(wb);
        expect(setSort(wb, 'sheet1', 'p1', { ...sort })).toBe(wb);
        wb = setSort(wb, 'sheet1', 'p1', undefined);
        expect(pill(wb, 'p1')).toEqual({ id: 'p1', field: 'region' });
    });
});

describe('setTableCalc', () => {
    const runningTotal: TableCalc = {
        quick: { type: 'runningTotal', aggregation: 'sum' },
        compute: { using: 'specific', fields: [{ field: 'region' }] },
    };

    it('sets and clears a table calc on a measure', () => {
        let wb = setTableCalc(workbook(), 'sheet1', 'p3', runningTotal);
        expect(pill(wb, 'p3')?.tableCalc).toEqual(runningTotal);
        expectValid(wb);
        wb = setTableCalc(wb, 'sheet1', 'p3', undefined);
        expect(pill(wb, 'p3')).toEqual({ id: 'p3', field: 'sales', aggregation: 'sum' });
    });

    it('refuses dimensions', () => {
        expect(() => setTableCalc(workbook(), 'sheet1', 'p1', runningTotal)).toThrow(
            'only apply to measures',
        );
    });
});

describe('setDualAxis', () => {
    it('turns dual axis on and off', () => {
        let wb = setDualAxis(workbook(), 'sheet1', 'p4', true, true);
        expect(pill(wb, 'p4')?.dualAxis).toEqual({ synchronized: true });
        expectValid(wb);
        expect(setDualAxis(wb, 'sheet1', 'p4', true, true)).toBe(wb);
        wb = setDualAxis(wb, 'sheet1', 'p4', false);
        expect(pill(wb, 'p4')?.dualAxis).toBeUndefined();
        expect(setDualAxis(wb, 'sheet1', 'p4', false)).toBe(wb);
    });

    it('needs two continuous pills next to each other on Rows or Columns', () => {
        const wb = workbook();
        expect(() => setDualAxis(wb, 'sheet1', 'p3', true)).toThrow('two continuous pills');
        expect(() => setDualAxis(wb, 'sheet1', 'p2', true)).toThrow('two continuous pills');
        const onColor = addFieldToShelf(wb, 'sheet1', 'quantity', {
            shelf: 'marks',
            encoding: 'size',
        });
        expect(() => setDualAxis(onColor, 'sheet1', 'p5', true)).toThrow('Rows or Columns');
    });
});

describe('setHiddenValues', () => {
    it('hides members and clears with an empty list', () => {
        let wb = setHiddenValues(workbook(), 'sheet1', 'p1', ['South', null]);
        expect(pill(wb, 'p1')?.hiddenValues).toEqual(['South', null]);
        expect(setHiddenValues(wb, 'sheet1', 'p1', ['South', null])).toBe(wb);
        wb = setHiddenValues(wb, 'sheet1', 'p1', []);
        expect(pill(wb, 'p1')).toEqual({ id: 'p1', field: 'region' });
    });
});
