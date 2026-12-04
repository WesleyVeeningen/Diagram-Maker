import { addCalculatedField, type Workbook } from '../../spec/index.ts';
import { ordersDataSource } from '../../spec/examples/orders.ts';
import { blankWorkbook } from '../../spec/testing.ts';
import {
    analyzeFormula,
    defaultName,
    fieldShape,
    lineAndColumn,
    nameProblem,
    type AnalyzeEnv,
} from './analyze.ts';
import { createCalcCommand, editCalcCommand } from './commands.ts';

const getDataSource = (wb: Workbook, id: string) => wb.dataSources.find((ds) => ds.id === id)!;

const env: AnalyzeEnv = { dataSource: ordersDataSource, parameters: [] };

const messages = (formula: string) =>
    analyzeFormula(formula, env).diagnostics.map((d) => d.message);

describe('fieldShape', () => {
    it('makes an aggregate calc an AGG measure', () => {
        expect(fieldShape('aggregate', 'float')).toEqual({
            dataType: 'float',
            role: 'measure',
            kind: 'continuous',
            defaultAggregation: 'agg',
        });
    });

    it('makes a row-level number a SUM measure and anything else a dimension', () => {
        expect(fieldShape('row', 'integer')).toMatchObject({
            role: 'measure',
            defaultAggregation: 'sum',
        });
        expect(fieldShape('row', 'string')).toMatchObject({
            role: 'dimension',
            kind: 'discrete',
            defaultAggregation: 'countd',
        });
        expect(fieldShape('row', 'date')).toMatchObject({
            role: 'dimension',
            defaultAggregation: 'max',
        });
    });
});

describe('analyzeFormula', () => {
    it('works out the shape of a valid formula', () => {
        const analysis = analyzeFormula('SUM([Profit]) / SUM([Sales])', env);
        expect(analysis.diagnostics).toEqual([]);
        expect(analysis.level).toBe('aggregate');
        expect(analysis.shape).toMatchObject({
            dataType: 'float',
            role: 'measure',
            defaultAggregation: 'agg',
        });
    });

    it('treats an empty formula as nothing to check', () => {
        expect(analyzeFormula('  ', env)).toEqual({ diagnostics: [] });
    });

    it('reports checker errors with their span and no shape', () => {
        const formula = 'SUM([Profit]) / [Sales]';
        const analysis = analyzeFormula(formula, env);
        expect(analysis.shape).toBeUndefined();
        expect(analysis.diagnostics[0].message).toBe(
            "Cannot mix aggregate and non-aggregate values in '/'.",
        );
    });

    it('reports unknown fields and syntax errors', () => {
        expect(messages('[Nope] + 1').join(' ')).toMatch(/Nope/);
        expect(analyzeFormula('SUM([Sales]', env).shape).toBeUndefined();
    });

    it('reports what the SQL compiler does not support yet', () => {
        const analysis = analyzeFormula('RUNNING_SUM(SUM([Sales]))', env);
        expect(analysis.shape).toBeUndefined();
        expect(analysis.diagnostics.some((d) => d.severity === 'error')).toBe(true);
    });

    it('refuses a formula that is always NULL', () => {
        expect(messages('NULL')).toEqual(['The calculation always returns NULL.']);
    });
});

describe('names', () => {
    it('finds the first free default name', () => {
        expect(defaultName(ordersDataSource)).toBe('Calculation 1');
        const wb = addCalculatedField(blankWorkbook(), 'orders', {
            name: 'Calculation 1',
            formula: '1',
            dataType: 'integer',
            role: 'measure',
        });
        expect(defaultName(getDataSource(wb, 'orders'))).toBe('Calculation 2');
    });

    it('rejects empty, reserved and taken names, but not the field own name', () => {
        expect(nameProblem('  ', ordersDataSource)).toBe('Give the calculation a name.');
        expect(nameProblem('parameters', ordersDataSource)).toMatch(/reserved/);
        expect(nameProblem('Sales', ordersDataSource)).toMatch(/already exists/);
        expect(nameProblem('Sales', ordersDataSource, 'sales')).toBeUndefined();
        expect(nameProblem('Profit Ratio', ordersDataSource)).toBeUndefined();
    });

    it('gives 1-based line and column', () => {
        expect(lineAndColumn('a\nbc', 0)).toEqual({ line: 1, column: 1 });
        expect(lineAndColumn('a\nbc', 3)).toEqual({ line: 2, column: 2 });
    });
});

describe('commands', () => {
    const shape = fieldShape('aggregate', 'float');

    it('creates and then edits a calc', () => {
        const draft = { name: 'Profit Ratio', formula: 'SUM([Profit]) / SUM([Sales])', shape };
        const created = createCalcCommand('orders', draft);
        expect(created.label).toBe('Create Profit Ratio');
        const wb = created.apply(blankWorkbook());
        const field = getDataSource(wb, 'orders').fields.find((f) => f.name === 'Profit Ratio');
        expect(field).toMatchObject({
            source: 'calc',
            formula: draft.formula,
            defaultAggregation: 'agg',
        });

        const edited = editCalcCommand('orders', field!.id, { ...draft, name: 'Margin' }).apply(wb);
        expect(getDataSource(edited, 'orders').fields.find((f) => f.id === field!.id)?.name).toBe(
            'Margin',
        );
    });
});
