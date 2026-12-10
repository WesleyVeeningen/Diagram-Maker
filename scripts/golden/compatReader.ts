// Opens a workbook file the other app saved and checks it the way a user's open would:
// it parses and validates, and every sheet compiles and runs. Used by the compat test for
// fixtures/compat/web (written by this exporter) and fixtures/compat/mac (written by the
// Mac app, which this test opens as soon as the first file lands there).
import fs from 'node:fs';
import path from 'node:path';
import { compile } from '../../src/compiler/index.ts';
import { loadDataSource } from '../../src/data/load.ts';
import { createNodeEngine } from '../../src/data/nodeEngine.ts';
import type { Id, Workbook } from '../../src/spec/index.ts';
import { openWorkbook, unpackWorkbook } from '../../src/workbook/index.ts';

const ordersCsv = path.resolve(import.meta.dirname, '../../fixtures/orders.csv');

export interface CompatReport {
    file: string;
    problems: string[];
    // How many sheets compiled, and how many of those ran against data
    sheets: number;
    queried: number;
}

export function compatFiles(folder: string): string[] {
    if (!fs.existsSync(folder)) return [];
    return fs
        .readdirSync(folder)
        .filter((name) => name.endsWith('.dmw') || name.endsWith('.dmwx'))
        .sort()
        .map((name) => path.join(folder, name));
}

export async function checkCompatFile(file: string): Promise<CompatReport> {
    const report: CompatReport = { file, problems: [], sheets: 0, queried: 0 };
    const bytes = new Uint8Array(fs.readFileSync(file));

    let workbook: Workbook;
    const data: Record<Id, { name: string; bytes: Uint8Array }> = {};
    if (file.endsWith('.dmwx')) {
        const unpacked = unpackWorkbook(bytes);
        if (!unpacked.ok) {
            report.problems.push(`does not open: ${unpacked.diagnostics[0]?.message}`);
            return report;
        }
        workbook = unpacked.value.workbook;
        for (const [id, parquet] of Object.entries(unpacked.value.data)) {
            data[id] = { name: `${id}.parquet`, bytes: parquet };
        }
        for (const d of unpacked.diagnostics) {
            if (d.severity === 'error') report.problems.push(`${d.message} at ${d.path.join('/')}`);
        }
    } else {
        const opened = openWorkbook(new TextDecoder().decode(bytes));
        if (!opened.ok) {
            report.problems.push(`does not open: ${opened.diagnostics[0]?.message}`);
            return report;
        }
        workbook = opened.value;
        // A .dmw has no data of its own. The fixture file is the one data set both apps know.
        for (const ds of workbook.dataSources) {
            if (ds.connection.kind === 'file' && ds.connection.fileName === 'orders.csv') {
                data[ds.id] = {
                    name: 'orders.csv',
                    bytes: new Uint8Array(fs.readFileSync(ordersCsv)),
                };
            }
        }
    }

    // It must be valid: errors are problems, warnings are not
    const diagnostics = openWorkbook(JSON.stringify(workbook));
    if (diagnostics.ok) {
        for (const d of diagnostics.diagnostics) {
            if (d.severity === 'error') report.problems.push(`${d.message} at ${d.path.join('/')}`);
        }
    }

    const engine = await createNodeEngine();
    try {
        for (const dataSource of workbook.dataSources) {
            const file = data[dataSource.id];
            // Without data the sheets still have to compile
            const loaded = file ? await loadDataSource(engine, file, dataSource) : dataSource;
            for (const sheet of workbook.sheets.filter((s) => s.dataSourceId === dataSource.id)) {
                const result = compile(sheet, loaded, {
                    parameters: workbook.parameters,
                    now: '2024-12-31',
                });
                if (!result.ok) {
                    report.problems.push(
                        `sheet "${sheet.name}" does not compile: ${result.diagnostics[0]?.message}`,
                    );
                    continue;
                }
                report.sheets++;
                if (!file || !result.sql) continue;
                try {
                    await engine.run(result.sql);
                    report.queried++;
                } catch (error) {
                    report.problems.push(`sheet "${sheet.name}" does not run: ${String(error)}`);
                }
            }
        }
    } finally {
        await engine.close();
    }
    return report;
}
