# src/ui/marks: the Marks card, legends and Show Me

The Marks card and everything that hangs off it ([#20](https://github.com/WesleyVeeningen/Diagram-Maker/issues/20), vizql.md §3 and §6, architecture.md §4.6–4.7).

```
Marks card ─► commands (spec helpers) ─► store ─► pipeline: compile ─► DuckDB ─► fromPaneGrid
                                                                                  │
Legend ◄── scene.legends ◄── buildScene ◄─────────────────────────────────────────┘
Show Me ─► suggest([], sheet, fields) ─► click ─► showMeCommand (one undo step)
```

## Files

| File            | What it does                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `MarksCard.tsx` | Tabs per measure, mark type picker (Automatic names its pick), encoding drop targets, their pills |
| `cards.ts`      | Pure: which tabs a sheet has, the mark a card resolves to, the encodings it offers                |
| `cardState.ts`  | The open tab per sheet (UI state, not undoable) and `activeLayerId()` for the drag layer          |
| `commands.ts`   | Mark type, a measure's own card on and off, Show Me. Each wraps a spec helper                     |
| `Legend.tsx`    | Colour (slots or a ramp), shape and size legends beside the sheet, from the renderer's scene      |
| `legend.ts`     | The marks behind a legend entry, so pointing at it highlights them                                |
| `ShowMe.tsx`    | The top bar button and its panel: every chart, disabled ones with what they need                  |
| `glyphs.tsx`    | Our own 16px glyphs for mark types and charts. `Glyph.tsx` draws one                              |
| `marks.css`     | Semantic tokens only. Data colours arrive inline from the scene                                   |

## How each encoding gets to the screen

| Encoding | Compiler (`compile.ts`)                          | Renderer (`scene.ts`, `color.ts`)                                                       |
| -------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Color    | Discrete dimension adds to the LOD               | Discrete: categorical slots, folding into Other past the cap. Continuous: ramp          |
| Size     | Discrete dimension adds to the LOD               | Circles, squares and shapes: area-proportional (continuous) or ordered steps (discrete) |
| Label    | Discrete dimension adds to the LOD               | Bar tips, inside stacked segments when the text fits, beside points, the text mark      |
| Detail   | Adds to the LOD                                  | Part of the mark key, splits lines into series                                          |
| Tooltip  | A dimension is `ATTR()` and doesn't split marks  | Extra tooltip rows                                                                      |
| Shape    | Discrete only (error otherwise), adds to the LOD | One glyph per member; merged into the colour legend when both use the same field        |
| Path     | Read for line and polygon                        | Joins line and area points in that order                                                |

The discrete/continuous switch is the pill menu's (also on the card). It changes `kind` on the pill, so the compiler hands the renderer a discrete or continuous encoding.

## Choices worth knowing

- **Automatic** shows `Automatic` and, muted beside it, what it picked. The pick comes from Show Me's `autoMarkType`, the same rule the compiler runs, so the card can't disagree with the chart.
- **Tabs only when a shelf has two or more measures** (stacked axes or a dual axis), like the original. A scatter plot has one card. A measure tab starts out using the All card and offers "Give it its own marks" (`addMeasureLayer`).
- **Drops follow the open card.** The drag layer asks `activeLayerId()` and puts a `layerId` on encoding targets.
- **Show Me reads the fields in the view.** The data pane has no field selection yet, so `suggest()` gets an empty selection. Picking the chart the view already is adds no undo step.
- **Motion.** Show Me pops in (scale 0.97 and opacity, `--dur-base`, `--ease-out`, from its button) only when opened with the pointer; from the keyboard it just appears. Legends fade in with the chart's crossfade. Tiles press to 0.97.

## Gaps (the spec and the renderer, not this card)

- **One set of marks per chart.** `fromPaneGrid()` draws every pane with the first drawing card, so a measure's own mark type and encodings are kept in the spec but not drawn yet. The card says so. Per-layer drawing and the secondary axis belong with dual axis in the renderer (#29).
- **Cards with different detail** don't compile yet ("Marks cards with different detail are not supported yet"): Color on one measure's card only needs one query per LOD.
- **Size on bars and lines** isn't drawn (bar width, stroke width). There is no size legend for them either.
- **Labels on vertical stacked bars** only show when they fit inside the segment. Bars are at most 24px wide, so most don't.
- **Angle and pie, map, polygon, gantt** fall back to the nearest mark the renderer draws (see `compiled.ts`).
- **A continuous date on Color** colours by number only; dates fall to Other.
