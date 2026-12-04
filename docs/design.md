# Diagram Maker: visual language

Diagram Maker copies how Tableau works (fields dragged onto shelves, a Marks card, sheets and dashboards), not how it looks. This doc sets our own look. The tokens live in `src/ui/theme/`:

| File                                          | What it is                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `tokens.css`                                  | Every token as a CSS custom property, light and dark. Components use these.                                  |
| `base.css`                                    | Self-hosted IBM Plex, plus the browser surfaces: selection, focus ring, caret, scrollbars, tabular numerals. |
| `tokens.ts`                                   | The same palette values for code that needs raw hex (the chart renderer, exports), plus `seriesColors()`.    |
| `check-tokens.mjs`                            | `node src/ui/theme/check-tokens.mjs` fails if `tokens.css` and `tokens.ts` disagree.                         |
| `logo-mark.svg`                               | The logo mark.                                                                                               |
| `mock/shell.html`                             | Static mock of the app shell. Open it with `?theme=dark` or `?theme=light`.                                  |
| `mock/shell-light.png`, `mock/shell-dark.png` | Headless screenshots of the mock, 1440×900.                                                                  |

![App shell mock, light](../src/ui/theme/mock/shell-light.png)

![App shell mock, dark](../src/ui/theme/mock/shell-dark.png)

## Direction: the drafting table

An instrument for building charts, closer to a drafting table than a dashboard. Cool graphite neutrals, hairline rules, square-ish corners, and one signal colour (vermilion) that only appears where you are acting. The worksheet sits on a faint dot grid like paper on a cutting mat, with registration corners at two of its edges. The same corners frame the logo mark.

What keeps it away from Tableau's look:

- No white-and-blue chrome. Neutrals are graphite with a slight cool cast, and the accent is vermilion.
- Our own categorical palette (below), led by cobalt and viridian rather than Tableau 10's steel blue and orange.
- Discrete and continuous fields are told apart by **shape**: outlined pills for discrete, filled cobalt-tinted pills for continuous. Tableau uses blue and green fills for this.
- Our own icon set, drawn as SVG at a 1.5 stroke. No Tableau glyphs.

Mode: this is an **Operate** surface. Density, scanability and consistent behaviour come before expression. The brand shows in a few precise details: the dot grid, the corners, vermilion on the drop target, mono field expressions.

## Name and logo mark

The product is **Diagram Maker**. The wordmark is the name set in IBM Plex Sans SemiBold, with no custom lettering.

The mark (`logo-mark.svg`) is two registration corners around three rising bars. The last bar is vermilion: the mark you are placing. The ink parts use `currentColor`, so it works on either theme. Minimum size is 16px. Below that, drop the corners and keep the bars.

## Colour

### Neutrals: graphite

OKLCH hue 250 at chroma 0.006. Fourteen steps, from `--dm-graphite-0` (lightest) to `--dm-graphite-13`.

| Role                               | Token              | Light                       | Dark                  |
| ---------------------------------- | ------------------ | --------------------------- | --------------------- |
| Drafting table (behind everything) | `--surface-app`    | graphite-2 `#edf0f4`        | graphite-13 `#101214` |
| Panels, shelves, cards             | `--surface-panel`  | graphite-1 `#f4f7fb`        | graphite-12 `#15171a` |
| Sheet and chart surface            | `--surface-canvas` | graphite-0 `#fafcfe`        | graphite-11 `#1c1e21` |
| Inputs, empty shelf wells          | `--surface-sunken` | graphite-3                  | graphite-13           |
| Menus, tooltips                    | `--surface-raised` | `#ffffff`                   | graphite-10           |
| Primary text                       | `--ink-1`          | graphite-11                 | graphite-2            |
| Secondary text, axis titles        | `--ink-2`          | graphite-8 (6.9:1 on panel) | graphite-5 (9.6:1)    |
| Tertiary text                      | `--ink-3`          | `#66696c` (5.1:1 on panel)  | graphite-6 (6.3:1)    |
| Region hairlines                   | `--rule`           | graphite-4                  | graphite-10           |
| Control borders                    | `--rule-strong`    | graphite-5                  | graphite-9            |

All text tokens clear WCAG AA (4.5:1) on every surface they sit on.

### Accent: vermilion

`--accent` `#ec4f27`. Vermilion is **reserved for interaction**: the focus ring, the drop target a pill is hovering over, the insertion line, the caret and the text selection. It never encodes data, so a red mark in a chart always means data and never "selected". Primary buttons are ink-filled, not vermilion, so the accent stays rare enough to mean "you are acting here".

Vermilion and the critical status red are close in hue. That is acceptable because status always comes with an icon and a label (below), and vermilion never sits inside a chart.

### Categorical palette

Fixed order. Assign slots in sequence and never cycle. **The order is the colour-blind safety mechanism: do not reorder it.**

| Slot  | Name     | Light      | Dark       |
| ----- | -------- | ---------- | ---------- |
| 1     | cobalt   | `#325ac2`  | `#5981e0`  |
| 2     | viridian | `#0d8f73`  | `#23aa8a`  |
| 3     | ochre    | `#d79700`  | `#cd9219`  |
| 4     | plum     | `#a43687`  | `#c35aa4`  |
| 5     | moss     | `#679725`  | `#73a434`  |
| 6     | cerulean | `#3bacda`  | `#45a8d2`  |
| 7     | rust     | `#ba4e25`  | `#cf6139`  |
| 8     | heather  | `#aa84d4`  | `#ad87d7`  |
| Other | graphite | graphite-6 | graphite-7 |

How it was chosen: eight hues were set in OKLCH, then all 40,320 orderings were scored with the `dataviz` skill's validator. The chosen order is among the best for minimum adjacent colour-blind separation in both modes, and its first three slots also pass the all-pairs test. Results (OKLab ΔE×100, Machado 2009 protan/deutan simulation):

| Check                                        | Light (on `#fafcfe`)                                  | Dark (on `#1c1e21`) |
| -------------------------------------------- | ----------------------------------------------------- | ------------------- |
| Lightness band, chroma floor                 | pass                                                  | pass                |
| Worst adjacent CVD ΔE (target ≥ 8)           | 13.2                                                  | 11.2                |
| Worst adjacent normal-vision ΔE (floor ≥ 15) | 22.2                                                  | 19.4                |
| Slots 1–3 all-pairs CVD ΔE                   | 13.2                                                  | 11.2                |
| Contrast ≥ 3:1 vs surface                    | ochre, cerulean and heather fall below: relief needed | all pass            |

Rules that follow:

- **Series cap.** Bars, lines and stacks may use all 8 slots. Scatter, bubble, maps and small multiples put any two series side by side, so they cap at **3**. Past the cap, fold the rest into "Other" (graphite). `seriesColors(count, mode, pairing)` in `tokens.ts` applies this rule.
- **Colour follows the entity, never its rank.** A filter that removes series must not repaint the ones that remain.
- **Light-mode relief.** Three light slots sit under 3:1 against the canvas, so every chart ships a legend and a "View data" table view. With four or fewer series, also label the series directly.
- Text never takes a series colour. Labels and legends use the ink tokens, and a swatch beside the text carries the identity.

### Sequential

One hue (cobalt), `--dm-seq-100` `#e7effe` to `--dm-seq-900` `#142b67`, with lightness falling steadily. On light surfaces low values take the light end. On dark surfaces, reverse the ramp so low values recede into the surface. For ordinal data (tiers, funnel stages), start no lighter than step 300 so the first step still separates from the canvas.

### Diverging

Rust (negative) ↔ grey midpoint ↔ cobalt (positive), five steps per arm: `--dm-div-neg-5…1`, `--div-mid`, `--dm-div-pos-1…5`. Warm against cool reads as opposites, and the grey midpoint reads as "nothing". The midpoint is never a hue.

### Status

`good #1c8742`, `warning #e6ad00`, `serious #e16c10`, `critical #cc272e`. Status colours have a reserved meaning and are never used for "series 4". They always appear with an icon and a label, because warning sits close to ochre and serious sits close to rust.

### Chart chrome

Gridlines `--chart-grid` (hairline, recessive), baseline `--chart-axis`, tick labels `--chart-label` in 11px tabular numerals. Adjacent marks are separated by a 2px `--chart-gap` in the surface colour. Bars get 4px rounding on the data end only, and the baseline end stays square. A hovered mark gets a 1.5px ink outline and a tooltip, and the other marks are left alone.

## Type

**IBM Plex Sans** for the UI and **IBM Plex Mono** for field expressions. Plex is engineered and neutral, has true tabular figures, and its mono shares the sans's skeleton, so a pill like `SUM(Sales)` sits calmly next to sans labels. Both are self-hosted from `src/ui/theme/fonts/` under the SIL Open Font License (`fonts/OFL.txt`). The sans is one variable file covering weights 100–700.

Mono is for things that are code: pill expressions (`SUM(Sales)`, `YEAR(Order Date)`), calculated-field formulas, and the `calc` tag. Field names in the data pane are plain sans, so mono is not used as decoration.

| Token        | Size | Use                                            |
| ------------ | ---- | ---------------------------------------------- |
| `--text-xs`  | 11px | axis ticks, section labels in caps, status bar |
| `--text-sm`  | 12px | pills, field list, buttons, tooltips           |
| `--text-md`  | 13px | UI body                                        |
| `--text-lg`  | 15px | panel titles                                   |
| `--text-xl`  | 18px | sheet title                                    |
| `--text-xxl` | 22px | dashboard title, empty states                  |

13px is the UI body size on purpose: this is a dense tool, like an IDE. Line height is `--leading-ui` 1.4, or 1.2 for titles. Weights are 400, 500 and 600. Caps labels use `--tracking-caps` 0.06em and appear only on panel and section headings. Numbers in tables, axes and the status bar use `font-variant-numeric: tabular-nums`.

## Space, shape, depth

- **Space:** 4px grid. `--space-1` 2px, `--space-2` 4px, then 6, 8, 12, 16, 24, 32 and 48. Related items sit tight (2–6px), and regions are separated by 12–24px.
- **Radius:** pills 2px, controls 4px, panels 6px. Nothing rounder: corners stay sharp to fit the drafting direction.
- **Lines over boxes:** regions are split by 1px `--rule` hairlines, not shadows or nested cards.
- **Depth** exists only for things that float. `--shadow-pop` is for menus and tooltips. `--shadow-drag` is for a pill in flight, which also tilts by -1.5°. Both shadows have an offset and a soft blur, never a hard block.

## Layout: the app shell

```
┌ top bar 44 ──────────────────────────────────────────────────────────────┐
│ mark · name │ workbook · saved │ undo redo │ swap sort │ suggest … share │
├ data 248 ───┬ cards 196 ┬ Columns shelf ───────────────────────────────────┤
│ source      │ Pages     ├ Rows shelf ──────────────────────────────────────┤
│ search      │ Filters   │ ┌ sheet (on dot grid) ──────────┐ ┌ legend 188 ┐ │
│ Dimensions  │ Marks     │ │ title · subtitle · View data  │ │ Segment    │ │
│ Measures    │  type     │ │ chart                         │ │            │ │
│ Parameters  │  encodings│ └───────────────────────────────┘ └────────────┘ │
│             ├───────────┴─────────────────────────────────────────────────┤
│             │ sheet tabs 30                                               │
├─────────────┴─────────────────────────────────────────────────────────────┤
│ status bar 26: marks · rows × columns · SUM(…) · source refresh          │
└───────────────────────────────────────────────────────────────────────────┘
```

Pane widths and bar heights are tokens (`--pane-data-w`, `--topbar-h` and so on), so the real shell (DM-16) can use the same grid.

**Field pills**

|             | Discrete                       | Continuous                                   |
| ----------- | ------------------------------ | -------------------------------------------- |
| Shape       | outlined, canvas fill          | filled, `--pill-continuous-bg`               |
| Border      | `--pill-discrete-border` (ink) | `--pill-continuous-border` (cobalt)          |
| Text        | mono, ink                      | mono, cobalt-800                             |
| Aggregation | none                           | `SUM` / `AGG` at 75% opacity, then `(Field)` |

Type icons, at 12–14px: text lines for strings, a calendar for dates, a pin for geography, a ruler with a trend line for numbers, and a script _f_ for calculations. Measures tint their icon cobalt. Dimensions keep `--ink-3`.

**States shown in the mock:** a hovered field (`--surface-hover`), a field being dragged (40% opacity in the list plus a floating ghost pill), an active drop target (vermilion border, a 3px vermilion halo at 18%, a vermilion-wash header and an insertion line), the selected encoding (`--surface-selected`), a hovered mark (outline and tooltip), and the active sheet tab (2px ink top rule on the canvas colour).

## Motion

The app is used hundreds of times a day, so motion stays small and fast.

- `--ease-out` `cubic-bezier(0.23, 1, 0.32, 1)` for anything entering or responding. `--ease-in-out` for things moving on screen. Never `ease-in`.
- `--dur-fast` 120ms (press, hover), `--dur-base` 180ms (menus, popovers), `--dur-slow` 240ms (panels). Nothing over 300ms.
- Buttons scale to 0.97 on press. Hover effects only apply under `(hover: hover) and (pointer: fine)`.
- Keyboard-driven actions (shortcuts, undo, switching sheets with keys) have **no** animation.
- A pill dropping onto a shelf settles in 180ms ease-out from where it was released. A rejected drop returns to its source in 180ms.
- Chart re-renders after a shelf change crossfade (opacity only, 120ms). Marks do not fly around: the next frame should read as a new chart, not as an animation of the old one.
- `prefers-reduced-motion` cuts every transition to near zero (`base.css`).

## Theming

Light is the default. Dark follows the OS unless the root element has `data-theme="light"` or `data-theme="dark"`, which always wins. The dark values are written out twice in `tokens.css`, once inside the media query and once under the attribute selector, so either route works with no JavaScript. Keep the two blocks identical. Dark mode is designed, not inverted: the series colours are their own dark steps, validated against the dark canvas.

## Using the tokens

```css
@import '../ui/theme/tokens.css';
@import '../ui/theme/base.css';

.shelf {
  background: var(--surface-panel);
  border-bottom: var(--hairline) solid var(--rule);
}
```

```ts
import { seriesColors, sequential } from '../ui/theme/tokens';
const colors = seriesColors(segments.length, mode, 'adjacent');
```

Before shipping a palette change, re-run the `dataviz` validator on both modes and `node src/ui/theme/check-tokens.mjs`, then update the tables above.
