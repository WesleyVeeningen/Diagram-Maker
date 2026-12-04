// Checks a formula on every keystroke and works out the field it would become.
// Errors come from the parser and checker (src/calc), then from the SQL compiler
// (src/calc/sql), so "not supported yet" shows in the editor instead of on the sheet.
import { checkFormula, type Diagnostic, type Level } from '../../calc/index.ts';
import { formulaToSql } from '../../calc/sql/index.ts';
import type { Aggregation, DataSource, DataType, Kind, Parameter, Role } from '../../spec/index.ts';

// How a calc shows up in the data pane and what a pill of it starts as
export interface FieldShape {
    dataType: DataType;
    role: Role;
    kind: Kind;
    defaultAggregation: Aggregation;
}

export interface Analysis {
    diagnostics: Diagnostic[];
    level?: Level;
    // Set when the formula can be saved
    shape?: FieldShape;
}

export interface AnalyzeEnv {
    dataSource: DataSource;
    parameters: Parameter[];
    // The calc being edited, so a formula that refers to itself is caught
    fieldId?: string;
}

// Tableau's defaults: an aggregate calc is a measure that can only be AGG. A row-level
// number is a SUM measure; anything else (text, dates, booleans) is a dimension.
export function fieldShape(level: Level, dataType: DataType): FieldShape {
    if (level === 'aggregate') {
        return { dataType, role: 'measure', kind: 'continuous', defaultAggregation: 'agg' };
    }
    if (dataType === 'integer' || dataType === 'float') {
        return { dataType, role: 'measure', kind: 'continuous', defaultAggregation: 'sum' };
    }
    const defaultAggregation = dataType === 'date' || dataType === 'datetime' ? 'max' : 'countd';
    return { dataType, role: 'dimension', kind: 'discrete', defaultAggregation };
}

export function analyzeFormula(formula: string, env: AnalyzeEnv): Analysis {
    if (formula.trim() === '') return { diagnostics: [] };
    const { dataSource, parameters, fieldId } = env;

    const checked = checkFormula(formula, {
        fields: dataSource.fields,
        parameters,
        dataSourceName: dataSource.name,
        fieldId,
    });
    if (checked.diagnostics.some((d) => d.severity === 'error')) {
        return { diagnostics: checked.diagnostics, level: checked.level };
    }

    // Only the errors matter here, so every non-calc field reads as NULL
    const sql = formulaToSql(
        formula,
        {
            fields: dataSource.fields,
            parameters,
            weekStart: dataSource.weekStart,
            dataSourceName: dataSource.name,
            readField: () => ({ sql: 'NULL' }),
        },
        fieldId,
    );
    if (!sql.ok) return { diagnostics: sql.diagnostics, level: checked.level };

    const { dataType } = checked;
    if (dataType === 'null' || dataType === 'unknown') {
        const whole = { from: 0, to: formula.length };
        return {
            diagnostics: [
                { severity: 'error', message: 'The calculation always returns NULL.', ...whole },
            ],
            level: checked.level,
        };
    }
    return {
        diagnostics: checked.diagnostics,
        level: checked.level,
        shape: fieldShape(checked.level, dataType),
    };
}

// "Line 2, column 5" for a position in the formula
export function lineAndColumn(source: string, at: number): { line: number; column: number } {
    const before = source.slice(0, at).split('\n');
    return { line: before.length, column: before[before.length - 1].length + 1 };
}

// The problems with a name, or undefined when it can be saved
export function nameProblem(name: string, dataSource: DataSource, fieldId?: string) {
    const trimmed = name.trim();
    if (!trimmed) return 'Give the calculation a name.';
    if (trimmed.toLowerCase() === 'parameters') return '“Parameters” is a reserved name.';
    const clash = dataSource.fields.find((field) => field.name === trimmed && field.id !== fieldId);
    if (clash) return `A field called “${trimmed}” already exists.`;
    return undefined;
}

// "Calculation 1", "Calculation 2", ...: the first one that is free
export function defaultName(dataSource: DataSource): string {
    const taken = new Set(dataSource.fields.map((field) => field.name));
    for (let n = 1; ; n++) {
        const name = `Calculation ${n}`;
        if (!taken.has(name)) return name;
    }
}
