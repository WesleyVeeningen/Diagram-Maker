import { examples, ordersDataSource } from '../examples/index.ts';
import { blankWorkbook, deepFreeze, expectValid, sheetOf, storyWorkbook } from '../testing.ts';
import {
    addDataSource,
    addParameter,
    addSheet,
    createWorkbook,
    removeSheet,
    renameSheet,
    setParameterValue,
} from './workbook.ts';

describe('createWorkbook and addDataSource', () => {
    it('starts empty and valid', () => {
        const wb = createWorkbook();
        expect(wb).toEqual({
            version: 1,
            dataSources: [],
            parameters: [],
            sheets: [],
            dashboards: [],
            order: [],
        });
        expectValid(wb);
    });

    it('adds a data source once', () => {
        const wb = addDataSource(createWorkbook(), ordersDataSource);
        expect(wb.dataSources).toEqual([ordersDataSource]);
        expect(() => addDataSource(wb, ordersDataSource)).toThrow('already exists');
    });
});

describe('addSheet', () => {
    it('adds a blank sheet at the end of the tab order', () => {
        const wb = addSheet(blankWorkbook(), { dataSourceId: 'orders' });
        expect(wb.order).toEqual(['sheet1', 'sheet2']);
        expect(sheetOf(wb, 'sheet2')).toMatchObject({ name: 'Sheet 2', columns: [], rows: [] });
        expectValid(wb);
    });

    it('refuses unknown data sources and taken ids', () => {
        expect(() => addSheet(blankWorkbook(), { dataSourceId: 'nope' })).toThrow(
            'Unknown data source',
        );
        expect(() => addSheet(blankWorkbook(), { dataSourceId: 'orders', id: 'sheet1' })).toThrow(
            'already used',
        );
    });

    it('counts story ids as taken: they share the tab order', () => {
        const wb = storyWorkbook();
        const story = { ...wb.stories![0], id: 'sheet4' };
        const clashing = {
            ...wb,
            stories: [story],
            order: wb.order.map((id) => (id === 'story1' ? 'sheet4' : id)),
        };
        expect(addSheet(clashing, { dataSourceId: 'orders' }).sheets.at(-1)!.id).toBe('sheet5');
        expect(() => addSheet(wb, { dataSourceId: 'orders', id: 'story1' })).toThrow(
            'already used',
        );
    });
});

describe('renameSheet', () => {
    it('renames and refuses empty names', () => {
        const wb = renameSheet(blankWorkbook(), 'sheet1', 'Sales');
        expect(sheetOf(wb).name).toBe('Sales');
        expect(renameSheet(wb, 'sheet1', 'Sales')).toBe(wb);
        expect(() => renameSheet(wb, 'sheet1', '  ')).toThrow('empty');
    });
});

describe('removeSheet', () => {
    const dashboardWorkbook = () =>
        deepFreeze(examples.find((e) => e.id === 'dashboard')!.workbook);

    it('removes the sheet, its tiles and actions left without targets', () => {
        const wb = removeSheet(dashboardWorkbook(), 'sheet2');
        expect(wb.sheets.map((s) => s.id)).toEqual(['sheet1', 'sheet3']);
        expect(wb.order).toEqual(['sheet1', 'sheet3', 'dashboard1']);
        // The filter action only targeted sheet2; the highlight action is untouched
        expect(wb.dashboards[0].actions.map((a) => a.id)).toEqual(['action2']);
        expect(JSON.stringify(wb.dashboards[0].root)).not.toContain('sheet2');
        expectValid(wb);
    });

    it('removes legends and filter cards that belong to the sheet', () => {
        const wb = removeSheet(dashboardWorkbook(), 'sheet1');
        const root = JSON.stringify(wb.dashboards[0].root);
        expect(root).not.toContain('sheet1');
        expect(root).toContain('parameterControl');
        expect(wb.dashboards[0].actions).toEqual([]);
        // The filter that action wrote onto sheet2 goes with it
        expect(sheetOf(wb, 'sheet2').filters).toEqual([]);
        expectValid(wb);
    });

    it('throws for an unknown sheet', () => {
        expect(() => removeSheet(blankWorkbook(), 'nope')).toThrow('Unknown sheet');
    });
});

describe('addParameter and setParameterValue', () => {
    const parameter = {
        name: 'Top N',
        dataType: 'integer',
        value: 5,
        allowed: { kind: 'range', min: 1, max: 20 },
    } as const;

    it('adds a parameter and sets its value', () => {
        let wb = addParameter(blankWorkbook(), parameter);
        expect(wb.parameters[0].id).toBe('param1');
        wb = setParameterValue(wb, 'param1', 10);
        expect(wb.parameters[0].value).toBe(10);
        expect(setParameterValue(wb, 'param1', 10)).toBe(wb);
        expectValid(wb);
    });

    it('refuses taken ids and unknown parameters', () => {
        const wb = addParameter(blankWorkbook(), { ...parameter, id: 'n' });
        expect(() => addParameter(wb, { ...parameter, id: 'n' })).toThrow('already exists');
        expect(() => setParameterValue(wb, 'nope', 1)).toThrow('Unknown parameter');
    });
});
