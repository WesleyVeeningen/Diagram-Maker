// The real pipeline for the export tests, in Node: a sheet from src/spec/examples →
// compile → DuckDB on fixtures/orders.csv → assemble → fromPaneGrid → buildScene.
// Not exported from index.ts (it reads files with node:fs).
import { assemble, compile } from '../compiler/index.ts';
import { openOrders } from '../compiler/duckdbTesting.ts';
import { buildScene, fromPaneGrid, type Scene } from '../render/index.ts';
import { testTheme } from '../render/testing.ts';
import { chartExamples } from '../spec/examples/charts.ts';
import { ordersDataSource } from '../spec/examples/orders.ts';
import type { Sheet } from '../spec/index.ts';

export const exportSize = { width: 640, height: 400 };

export function exampleSheet(id: string): Sheet {
    const example = chartExamples.find((candidate) => candidate.id === id);
    if (!example) throw new Error(`No example ${id}`);
    return example.workbook.sheets[0];
}

/** Scenes for the given sheets, all from one DuckDB. */
export async function sheetScenes(
    sheets: Sheet[],
    size = exportSize,
    theme = testTheme,
): Promise<Scene[]> {
    const db = await openOrders(ordersDataSource);
    try {
        return sheets.map((sheet) => {
            const compiled = compile(sheet, ordersDataSource);
            if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
            const grid = assemble(compiled, db.run(compiled.sql ?? ''));
            const input = fromPaneGrid(grid, compiled.paneLayout);
            return buildScene(input.layout, input.rows, input.encoding, { theme, size });
        });
    } finally {
        db.close();
    }
}

/** RFC 4180 parser for checking our output: an unquoted empty field is null, "" is ''. */
export function parseCsv(text: string): (string | null)[][] {
    const rows: (string | null)[][] = [];
    let row: (string | null)[] = [];
    let i = 0;
    while (i < text.length) {
        let field: string | null;
        if (text[i] === '"') {
            // Quoted: runs to the next lone quote, "" is a quote
            let value = '';
            i++;
            for (;;) {
                if (i >= text.length) throw new Error('Unclosed quote');
                if (text[i] === '"') {
                    if (text[i + 1] === '"') {
                        value += '"';
                        i += 2;
                        continue;
                    }
                    i++;
                    break;
                }
                value += text[i++];
            }
            field = value;
        } else {
            const end = text.slice(i).search(/[,\r]/);
            const value = end < 0 ? text.slice(i) : text.slice(i, i + end);
            if (value.includes('"') || value.includes('\n'))
                throw new Error(`Bare quote or line break in ${JSON.stringify(value)}`);
            i += value.length;
            field = value === '' ? null : value;
        }
        row.push(field);
        if (text[i] === ',') i++;
        else if (text.startsWith('\r\n', i)) {
            i += 2;
            rows.push(row);
            row = [];
        } else if (i < text.length) throw new Error(`Unexpected ${JSON.stringify(text[i])}`);
    }
    if (row.length) rows.push(row);
    return rows;
}
