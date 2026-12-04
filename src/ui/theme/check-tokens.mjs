// Fails when tokens.css and tokens.ts disagree on a palette value.
// Run: node src/ui/theme/check-tokens.mjs  (Node 23.6+ strips the TS types itself)

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as t from './tokens.ts';

const cssPath = fileURLToPath(new URL('./tokens.css', import.meta.url));
const css = readFileSync(cssPath, 'utf8');

// Light block: everything before the first dark override. Dark block: the explicit
// data-theme override. Match either quote style, since the formatter may change it.
const find = (pattern, what) => {
    const at = css.search(pattern);
    if (at === -1) throw new Error(`tokens.css: could not find the ${what}`);
    return at;
};
const lightBlock = css.slice(0, find(/@media \(prefers-color-scheme: dark\)/, 'dark media query'));
const darkBlock = css.slice(find(/:root\[data-theme=['"]dark['"]\]/, 'data-theme dark block'));

const read = (block, name) =>
    block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1].toLowerCase();

const expected = [];
for (const [step, hex] of Object.entries(t.violet))
    expected.push([lightBlock, `dm-violet-${step}`, hex]);
const uiNames = {
    app: 'surface-app',
    panel: 'surface-panel',
    canvas: 'surface-canvas',
    sunken: 'surface-sunken',
    raised: 'surface-raised',
    ink1: 'ink-1',
    ink2: 'ink-2',
    ink3: 'ink-3',
    chartGrid: 'chart-grid',
    chartAxis: 'chart-axis',
};
for (const [mode, block] of [
    ['light', lightBlock],
    ['dark', darkBlock],
]) {
    for (const [key, hex] of Object.entries(t.ui[mode])) expected.push([block, uiNames[key], hex]);
    for (const [name, hex] of Object.entries(t.status[mode]))
        expected.push([block, `status-${name}`, hex]);
    expected.push([block, 'series-other', t.otherSeries[mode]]);
    expected.push([block, 'div-mid', t.diverging.midpoint[mode]]);
}
t.sequential.forEach((hex, i) => expected.push([lightBlock, `dm-seq-${(i + 1) * 100}`, hex]));
t.diverging.negative.forEach((hex, i) => expected.push([lightBlock, `dm-div-neg-${5 - i}`, hex]));
t.diverging.positive.forEach((hex, i) => expected.push([lightBlock, `dm-div-pos-${i + 1}`, hex]));
t.categorical.light.forEach((hex, i) => expected.push([lightBlock, `series-${i + 1}`, hex]));
t.categorical.dark.forEach((hex, i) => expected.push([darkBlock, `series-${i + 1}`, hex]));

const mismatches = expected.filter(([block, name, hex]) => read(block, name) !== hex.toLowerCase());
for (const [block, name, hex] of mismatches) {
    console.error(
        `--${name}: tokens.css has ${read(block, name) ?? 'nothing'}, tokens.ts has ${hex}`,
    );
}
if (mismatches.length) process.exit(1);
console.log(`tokens.css and tokens.ts agree on ${expected.length} values`);
