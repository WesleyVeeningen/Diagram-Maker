# Diagram Maker: visual language

Diagram Maker copies how Tableau works (fields dragged onto shelves, a Marks card, sheets and dashboards), not how it looks. This doc sets our own look. The tokens live in `src/ui/theme/`:

| File                                          | What it is                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `tokens.css`                                  | Every token as a CSS custom property, light and dark. Components use these.                               |
| `base.css`                                    | The browser surfaces: type, selection, focus ring, caret, scrollbars, tabular numerals.                   |
| `tokens.ts`                                   | The same palette values for code that needs raw hex (the chart renderer, exports), plus `seriesColors()`. |
| `check-tokens.mjs`                            | `node src/ui/theme/check-tokens.mjs` fails if `tokens.css` and `tokens.ts` disagree.                      |
| `logo-mark.svg`                               | The logo mark.                                                                                            |
| `mock/shell.html`                             | Static mock of the app shell. Open it with `?theme=dark` or `?theme=light`.                               |
| `mock/shell-light.png`, `mock/shell-dark.png` | Headless screenshots of the mock, 1440×900.                                                               |

![App shell mock, light](../src/ui/theme/mock/shell-light.png)

![App shell mock, dark](../src/ui/theme/mock/shell-dark.png)

## Direction: a native Mac tool

The style follows the Maben apps ([maben.gg](https://maben.gg)): near-black and white surfaces, hairline rules instead of boxes, the platform's own fonts, 7px corners, and one bright accent that only appears where you are acting. Each Maben app owns one accent (Base pink, Awake green, Schema lime, Study yellow, Sweep cyan). Diagram Maker takes **ultraviolet**, a hue none of them uses, so it reads as a sibling and not a copy. We borrow the style, never a Maben name, logo or screen.

What it looks like in practice:

- Surfaces are flat. Bars (top, tabs, status) sit one step off the canvas, panels one more. No gradients, no glass, no drop shadows on panels.
- The active item gets the accent as a detail, not a fill: a 2px top line on the active tab, a tinted icon on the selected field, a violet border on the drop target.
- One filled violet button per view at most (the primary action). Every other button is quiet: a wash fill with ink text.
- Segmented controls (Data / Analytics, Discrete / Continuous) have an ink-filled "on" segment, like a native Mac segmented control.

What keeps it away from Tableau's look:

- No white-and-blue chrome. Neutrals are near-black and white, and the accent is violet.
- Our own categorical palette (below), led by cobalt and viridian rather than Tableau 10's steel blue and orange.
- Discrete and continuous fields are told apart by **shape**: outlined pills for discrete, filled cobalt-tinted pills for continuous. Tableau uses blue and green fills for this.
- Our own icon set, drawn as SVG at a 1.8 stroke with round caps. No Tableau glyphs.

Mode: this is an **Operate** surface. Density, scanability and consistent behaviour come before expression.

## Name and logo mark

The product is **Diagram Maker**. The wordmark is the name set in the system sans at semibold, with no custom lettering.

The mark (`logo-mark.svg`) is two corners around three rising bars. The last bar is violet: the mark you are placing. It uses violet-600 `#733bde`, which clears 3:1 on both the white and the near-black canvas. The ink parts use `currentColor`, so it works on either theme. Minimum size is 16px. Below that, drop the corners and keep the bars. The favicon (`public/favicon.svg`) flips its ink and accent with the browser's colour scheme.

## Colour

### Surfaces and ink

Light is faintly cool, dark is neutral. Values are written out per theme (there is no shared grey ramp), and `tokens.ts` mirrors them as `ui.light` / `ui.dark`.

| Role                          | Token                | Light     | Dark       |
| ----------------------------- | -------------------- | --------- | ---------- |
| Bars: top, sheet tabs, status | `--surface-app`      | `#fafafb` | `#0b0b0d`  |
| Panels, shelves, cards        | `--surface-panel`    | `#f6f6f8` | `#0e0e0f`  |
| Sheet and chart surface       | `--surface-canvas`   | `#ffffff` | `#09090a`  |
| Inputs, empty shelf wells     | `--surface-sunken`   | `#efeff1` | `#151517`  |
| Menus, tooltips               | `--surface-raised`   | `#ffffff` | `#18181a`  |
| Hover wash                    | `--surface-hover`    | black 4%  | white 5%   |
| Selected wash                 | `--surface-selected` | black 7%  | white 9%   |
| Primary text                  | `--ink-1`            | `#111113` | `#f5f5f5`  |
| Secondary text, axis titles   | `--ink-2`            | `#45454d` | `#b3b3b3`  |
| Tertiary text                 | `--ink-3`            | `#6a6a73` | `#8c8c8c`  |
| Region hairlines              | `--rule`             | black 9%  | white 7.5% |
| Control borders               | `--rule-strong`      | black 16% | white 14%  |

Every text token clears WCAG AA (4.5:1) on every surface it sits on. The tightest pair is `--ink-3` on `--surface-sunken`: 4.66:1 light, 5.42:1 dark.

### Accent: ultraviolet

OKLCH hue 292. Six steps, `--dm-violet-50` to `--dm-violet-700`:

| Step | Hex       | Use                                                              |
| ---- | --------- | ---------------------------------------------------------------- |
| 50   | `#f3f0ff` | `--accent-wash`, light                                           |
| 300  | `#bfafff` | `--accent-ink` (text on the wash), dark                          |
| 400  | `#ae96ff` | `--accent-strong` and `--focus-ring`, dark                       |
| 500  | `#9d7cff` | `--accent`: fills in both themes, always with black text (6.8:1) |
| 600  | `#733bde` | `--accent-strong` and `--focus-ring`, light (6.2:1 on white)     |
| 700  | `#5623ae` | `--accent-ink` (text on the wash), light (8.3:1)                 |

`--accent` is for fills and `--accent-on` (black) is the text on them. `--accent-strong` is for lines, icons and text drawn in the accent: the focus ring, the insertion line, the active tab's top line, the selected field's icon.

Violet is **reserved for interaction**: focus, the drop target a pill is hovering over, the insertion line, the active tab, the one primary button, the caret and the text selection. It never encodes data, so a violet mark in a chart always means data and never "selected". Heather (series 8) is close to violet-500 in lightness. That is acceptable because the accent never sits inside a chart, but keep it that way.

### Categorical palette

Fixed order. Assign slots in sequence and never cycle. **The order is the colour-blind safety mechanism: do not reorder it.**

| Slot  | Name     | Light     | Dark      |
| ----- | -------- | --------- | --------- |
| 1     | cobalt   | `#325ac2` | `#5981e0` |
| 2     | viridian | `#0d8f73` | `#23aa8a` |
| 3     | ochre    | `#d79700` | `#cd9219` |
| 4     | plum     | `#a43687` | `#c35aa4` |
| 5     | moss     | `#679725` | `#73a434` |
| 6     | cerulean | `#3bacda` | `#45a8d2` |
| 7     | rust     | `#ba4e25` | `#cf6139` |
| 8     | heather  | `#aa84d4` | `#ad87d7` |
| Other | grey     | `#8e8e93` | `#6e6e73` |

How it was chosen: eight hues were set in OKLCH, then all 40,320 orderings were scored with the `dataviz` skill's validator. The chosen order is among the best for minimum adjacent colour-blind separation in both modes, and its first three slots also pass the all-pairs test. Results (OKLab ΔE×100, Machado 2009 protan/deutan simulation):

| Check                                        | Light (on `#ffffff`)                      | Dark (on `#09090a`) |
| -------------------------------------------- | ----------------------------------------- | ------------------- |
| Lightness band, chroma floor                 | pass                                      | pass                |
| Worst adjacent CVD ΔE (target ≥ 8)           | 13.2                                      | 11.2                |
| Worst adjacent normal-vision ΔE (floor ≥ 15) | 22.2                                      | 19.4                |
| Slots 1–3 all-pairs CVD ΔE                   | 13.2                                      | 11.2                |
| Contrast ≥ 3:1 vs surface                    | ochre (2.5) and cerulean (2.6) fall below | all pass (≥ 5.0)    |

The ΔE rows compare the slots with each other, so they did not change when the canvases moved to pure white and near-black.

Rules that follow:

- **Series cap.** Bars, lines and stacks may use all 8 slots. Scatter, bubble, maps and small multiples put any two series side by side, so they cap at **3**. Past the cap, fold the rest into "Other" (grey). `seriesColors(count, mode, pairing)` in `tokens.ts` applies this rule.
- **Colour follows the entity, never its rank.** A filter that removes series must not repaint the ones that remain.
- **Light-mode relief.** Two light slots sit under 3:1 against the canvas, so every chart ships a legend and a "View data" table view. With four or fewer series, also label the series directly.
- Text never takes a series colour. Labels and legends use the ink tokens, and a swatch beside the text carries the identity.

### Sequential

One hue (cobalt), `--dm-seq-100` `#e7effe` to `--dm-seq-900` `#142b67`, with lightness falling steadily. On light surfaces low values take the light end. On dark surfaces, reverse the ramp so low values recede into the surface. For ordinal data (tiers, funnel stages), start no lighter than step 300 so the first step still separates from the canvas.

### Diverging

Rust (negative) ↔ grey midpoint ↔ cobalt (positive), five steps per arm: `--dm-div-neg-5…1`, `--div-mid`, `--dm-div-pos-1…5`. Warm against cool reads as opposites, and the grey midpoint (`#e3e3e6` light, `#2e2e32` dark) reads as "nothing". The midpoint is never a hue.

### Status

Status colours have a reserved meaning and are never used for "series 4". They always appear with an icon and a label, because warning sits close to ochre and serious sits close to rust. Each theme has its own steps so status text stays readable (at least 4.5:1 on canvas and panel).

| Token               | Light     | Dark      |
| ------------------- | --------- | --------- |
| `--status-good`     | `#0e7a4a` | `#30d158` |
| `--status-warning`  | `#8a6000` | `#ffd60a` |
| `--status-serious`  | `#b4530a` | `#ff9f33` |
| `--status-critical` | `#c9202c` | `#ff6b66` |

### Chart chrome

Gridlines `--chart-grid` (hairline, recessive), baseline `--chart-axis`, tick labels `--chart-label` in 11px tabular numerals. Adjacent marks are separated by a 2px `--chart-gap` in the surface colour. Bars get 4px rounding on the data end only, and the baseline end stays square. A hovered mark gets a 1.5px ink outline and a tooltip, and the other marks are left alone.

## Type

The platform's own fonts: **SF Pro** for the UI and **SF Mono** for field expressions on a Mac (`-apple-system`, `ui-monospace`), with Segoe UI and Consolas on Windows. Nothing is downloaded, the app looks native on each platform, and SF has true tabular figures. `Inter Variable` is in the stack for systems that have it installed.

Mono is for things that are code: pill expressions (`SUM(Sales)`, `YEAR(Order Date)`), calculated-field formulas, the `calc` tag and values in "View data" tables. Field names in the data pane are plain sans, so mono is not used as decoration.

| Token        | Size | Use                                            |
| ------------ | ---- | ---------------------------------------------- |
| `--text-xs`  | 11px | axis ticks, section labels in caps, status bar |
| `--text-sm`  | 12px | pills, field list, buttons, segmented controls |
| `--text-md`  | 13px | UI body                                        |
| `--text-lg`  | 15px | panel titles                                   |
| `--text-xl`  | 18px | sheet title                                    |
| `--text-xxl` | 22px | dashboard title, empty states                  |

13px is the UI body size on purpose: this is a dense tool, like a database client. Line height is `--leading-ui` 1.35, or 1.2 for titles. Weights are 400, 500 and 600: 600 for the workbook name, panel titles, the "on" segment and column headers. Caps labels use `--tracking-caps` 0.05em at 600 in `--ink-3`, and appear only on section headings. Numbers in tables, axes and the status bar use `font-variant-numeric: tabular-nums`.

## Space, shape, depth

- **Space:** 4px grid. `--space-1` 2px, `--space-2` 4px, then 6, 8, 12, 16, 24, 32 and 48. Related items sit tight (2–6px), and regions are separated by 12–24px.
- **Radius:** pills 6px, controls (buttons, inputs, list rows) 7px, panels and segmented controls 9px, a floating window 13px.
- **Lines over boxes:** regions are split by 1px `--rule` hairlines, not shadows or nested cards.
- **Depth** exists only for things that float. `--shadow-pop` is for menus and tooltips. `--shadow-drag` is for a pill in flight, which also tilts by -1.5°. In dark mode both shadows add a 1px white ring at 6–8%, because a black shadow alone disappears on a near-black surface.

## Layout: the app shell

```
┌ top bar 46 ──────────────────────────────────────────────────────────────┐
│ mark · workbook · source tag │ undo redo │ swap sort │ suggest … share   │
├ data 236 ───┬ cards 196 ┬ Columns shelf ───────────────────────────────────┤
│ Data|Analyt.│ Pages     ├ Rows shelf ──────────────────────────────────────┤
│ search      │ Filters   │ ┌ sheet ────────────────────────┐ ┌ legend 188 ┐ │
│ DIMENSIONS  │ Marks     │ │ title · subtitle · View data  │ │ Segment    │ │
│ MEASURES    │  type     │ │ chart                         │ │            │ │
│ PARAMETERS  │  encodings│ └───────────────────────────────┘ └────────────┘ │
│             ├───────────┴─────────────────────────────────────────────────┤
│             │ sheet tabs 36                                               │
├─────────────┴─────────────────────────────────────────────────────────────┤
│ status bar 28: marks · rows × columns · SUM(…) · source refresh          │
└───────────────────────────────────────────────────────────────────────────┘
```

Pane widths and bar heights are tokens (`--pane-data-w`, `--topbar-h` and so on), so the real shell (DM-16) can use the same grid.

**Field pills**

|             | Discrete                        | Continuous                                   |
| ----------- | ------------------------------- | -------------------------------------------- |
| Shape       | outlined, canvas fill           | filled, `--pill-continuous-bg`               |
| Border      | `--pill-discrete-border` (grey) | `--pill-continuous-border` (cobalt)          |
| Text        | mono, ink                       | mono, cobalt-800 (cobalt-200 dark)           |
| Aggregation | none                            | `SUM` / `AGG` at 75% opacity, then `(Field)` |

Type icons, at 12–14px: text lines for strings, a calendar for dates, a pin for geography, a ruler with a trend line for numbers, and a script _f_ for calculations. Measures tint their icon cobalt. Dimensions keep `--ink-3`.

**States shown in the mock:** a hovered field (`--surface-hover`), the selected field (`--surface-selected`, icon in `--accent-strong`), a field being dragged (40% opacity in the list plus a floating ghost pill), an active drop target (`--accent-strong` border, a 3px `--accent` halo at 25%, an `--accent-wash` header and an insertion line), the selected encoding (`--surface-selected`), a hovered mark (outline and tooltip), the active sheet tab (canvas fill with a 2px `--accent` top line) and the one primary button (`--accent` fill, black text).

## Motion

The app is used hundreds of times a day, so motion stays small and fast.

- `--ease-out` `cubic-bezier(0.165, 0.84, 0.44, 1)` for anything entering or responding, `--ease-out-strong` `cubic-bezier(0.19, 1, 0.22, 1)` for a pill settling into place. `--ease-in-out` for things moving on screen. Never `ease-in`.
- `--dur-fast` 150ms (press, hover), `--dur-base` 200ms (menus, popovers), `--dur-slow` 240ms (panels). Nothing over 300ms.
- Buttons scale to 0.97 on press. Hover effects only apply under `(hover: hover) and (pointer: fine)`.
- Keyboard-driven actions (shortcuts, undo, switching sheets with keys) have **no** animation.
- A pill dropping onto a shelf settles in 200ms `--ease-out-strong` from where it was released. A rejected drop returns to its source in 200ms.
- Chart re-renders after a shelf change crossfade (opacity only, 150ms). Marks do not fly around: the next frame should read as a new chart, not as an animation of the old one.
- `prefers-reduced-motion` cuts every transition to near zero (`base.css`).

## Theming

Light is the default. Dark follows the OS unless the root element has `data-theme="light"` or `data-theme="dark"`, which always wins. The dark values are written out twice in `tokens.css`, once inside the media query and once under the attribute selector, so either route works with no JavaScript. Keep the two blocks identical. Dark mode is designed, not inverted: the series and status colours are their own dark steps, checked against the dark canvas.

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
import { seriesColors, sequential, ui } from '../ui/theme/tokens';
const colors = seriesColors(segments.length, mode, 'adjacent');
const gridline = ui[mode].chartGrid;
```

Before shipping a palette change, re-run the `dataviz` validator on both modes and `node src/ui/theme/check-tokens.mjs`, then update the tables above. To change the accent, edit the six `--dm-violet-*` steps and `violet` in `tokens.ts`. Every component reads the semantic `--accent*` tokens, so nothing else moves.
