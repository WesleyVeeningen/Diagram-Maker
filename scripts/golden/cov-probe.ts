import { examples } from '../../src/spec/index.ts';
import { openWorkbook, saveWorkbook } from '../../src/workbook/index.ts';
import { unusedPaths } from './coverage.ts';
import { everything } from './workbooks.ts';
const all = [...examples.map((e) => e.workbook), ...Object.values(everything)];
for (const [name, wb] of Object.entries(everything)) {
    const r = openWorkbook(saveWorkbook(wb));
    console.log(name, r.ok, JSON.stringify(r.diagnostics.slice(0, 8)));
}
console.log(unusedPaths(all.map((w) => JSON.parse(saveWorkbook(w)))).join('\n'));
