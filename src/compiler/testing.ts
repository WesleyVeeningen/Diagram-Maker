// Shared setup for the compiler tests. Not exported from index.ts.
import { chartExamples, type Example } from '../spec/examples/charts.ts';
import type { DataSource, Scalar, Sheet } from '../spec/index.ts';
import { compile } from './compile.ts';
import type { CompileOptions, HeaderLevel, PaneLayout, Row, ShelfLayout } from './types.ts';

export function example(id: string): Example {
    const found = chartExamples.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`No example ${id}`);
    return found;
}

export function exampleSheet(id: string): { sheet: Sheet; dataSource: DataSource } {
    const { workbook } = example(id);
    return { sheet: workbook.sheets[0], dataSource: workbook.dataSources[0] };
}

// compile(), failing the test when it isn't ok
export function compileOk(sheet: Sheet, dataSource: DataSource, options?: CompileOptions) {
    const result = compile(sheet, dataSource, options);
    if (!result.ok) {
        throw new Error(`compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    }
    return result;
}

// Whitespace doesn't matter when comparing SQL
export function normalizeSql(sql: string | null): string {
    return (sql ?? '').replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
}

// The marks query around one SELECT body, the way compile() renders it when every other
// stage is empty
export function marksQuery(body: string, orderBy: string): string {
    return normalizeSql(`WITH marks AS (${body}) SELECT * FROM marks ORDER BY ${orderBy}`);
}

// Result rows from column names and value lists
export function table(columns: string[], values: Scalar[][]): Row[] {
    return values.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]])));
}

// A compact, readable picture of a pane layout for assertions
export function describeLayout(layout: PaneLayout) {
    const header = (level: HeaderLevel) => {
        let text = `${level.caption} → ${level.column}`;
        if (level.join === 'cross') text += ' (cross)';
        if (level.direction === 'desc') text += ' desc';
        return text;
    };
    const shelf = (s: ShelfLayout) => ({
        algebra: s.algebra,
        headers: s.headers.map(header),
        axes: s.axes.map((slot) =>
            slot.pills.map((p) => `${p.caption} → ${p.column} @${p.layer}`).join(' & '),
        ),
    });
    return {
        columns: shelf(layout.columns),
        rows: shelf(layout.rows),
        pages: layout.pages.map(header),
        layers: layout.layers.map(
            (layer) =>
                `${layer.id}: ${layer.markType}${layer.automatic ? ' (auto)' : ''}` +
                `${layer.stacked ? ' stacked' : ''}`,
        ),
    };
}
