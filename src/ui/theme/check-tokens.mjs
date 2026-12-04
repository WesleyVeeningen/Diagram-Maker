// Fails when tokens.css and tokens.ts disagree on a palette value.
// Run: node src/ui/theme/check-tokens.mjs  (Node 23.6+ strips the TS types itself)

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as t from "./tokens.ts";

const cssPath = fileURLToPath(new URL("./tokens.css", import.meta.url));
const css = readFileSync(cssPath, "utf8");

// The light block is everything before the first dark override.
const lightBlock = css.slice(0, css.indexOf("@media (prefers-color-scheme: dark)"));
const darkBlock = css.slice(css.indexOf(':root[data-theme="dark"]'));

const read = (block, name) => block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1].toLowerCase();

const expected = [];
t.graphite.forEach((hex, i) => expected.push([lightBlock, `dm-graphite-${i}`, hex]));
for (const [step, hex] of Object.entries(t.vermilion)) expected.push([lightBlock, `dm-vermilion-${step}`, hex]);
t.sequential.forEach((hex, i) => expected.push([lightBlock, `dm-seq-${(i + 1) * 100}`, hex]));
t.diverging.negative.forEach((hex, i) => expected.push([lightBlock, `dm-div-neg-${5 - i}`, hex]));
t.diverging.positive.forEach((hex, i) => expected.push([lightBlock, `dm-div-pos-${i + 1}`, hex]));
for (const [name, hex] of Object.entries(t.status)) expected.push([lightBlock, `dm-status-${name}`, hex]);
t.categorical.light.forEach((hex, i) => expected.push([lightBlock, `series-${i + 1}`, hex]));
t.categorical.dark.forEach((hex, i) => expected.push([darkBlock, `series-${i + 1}`, hex]));

const mismatches = expected.filter(([block, name, hex]) => read(block, name) !== hex.toLowerCase());
for (const [block, name, hex] of mismatches) {
  console.error(`--${name}: tokens.css has ${read(block, name) ?? "nothing"}, tokens.ts has ${hex}`);
}
if (mismatches.length) process.exit(1);
console.log(`tokens.css and tokens.ts agree on ${expected.length} values`);
