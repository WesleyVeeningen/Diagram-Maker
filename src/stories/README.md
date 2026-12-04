# src/stories: stories (#33)

A story is a sequence of **story points**. Each point shows one sheet or dashboard with a caption, plus the view state laid over it: filter values, parameter values and the highlights of dashboard actions (docs/recon/dashboards-sharing.md §3).

| File                      | What it does                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `schema.ts`               | The zod types: `Story`, `StoryPoint`, `PointState`                                   |
| `model.ts`                | Pure helpers: add, rename and remove stories; add, duplicate, move, caption points   |
|                           | and capture or apply a point's state                                                 |
| `commands.ts`             | One undoable editor command per user action                                          |
| `file.ts`                 | Reading stories back when a `.dmw` or `.dmwx` opens (`src/workbook/open.ts` uses it) |
| `useLivePoint.ts`         | The point on screen as a scratch editor store, its captured state, dirty and Revert  |
| `useStoryCursor.ts`       | Which point is on screen, and which way the story moved                              |
| `PointCanvas.tsx`         | Draws a point's sheet or dashboard with the viewer's components                      |
| `Navigator.tsx`           | The navigator: captions, numbers, dots or arrows; drag and Alt + arrow to reorder    |
| `StoryFrame.tsx`          | Title, navigator and the point at the story's size, for the editor and the viewer    |
| `StoryEditor.tsx`         | The editor: pane (add points, options, size) and the work area with Update / Revert  |
| `StoryPlayer.tsx`         | The read-only player in the viewer; the arrow keys step through the points           |
| `tabs.tsx`, `stories.css` | Icons and the New story button; styles (semantic tokens only)                        |

## Where stories live

The spec (`src/spec`) has no stories yet. docs/architecture.md §3 plans them as `Workbook.stories?: Story[]`, with story ids in `order`. That is exactly how this folder keeps them, without touching the spec:

- **In memory**, stories ride on the workbook object as an extra `stories` key, and their ids sit in `order` next to sheets and dashboards. Spec helpers spread the workbook, so they carry stories along, and every undo snapshot holds them. A workbook without stories has no `stories` key at all.
- **In a file**, `saveWorkbook` writes the object as it is, so a `.dmw` (and `workbook.json` inside a `.dmwx`) has a top-level `stories` list. `openWorkbook` takes it off before the spec's strict schema and `validate()` see the file (`splitStories`), then checks it with `storiesSchema` and puts it back (`joinStories`). Broken stories open with a warning instead of failing the workbook.

When the spec adopts `stories`, `schema.ts` moves there and `file.ts` goes away. Files already have the right shape.

## Point state

A point keeps only what differs from the workbook, so editing a sheet still changes every point that shows it, like Tableau:

- `filters`: per sheet, a patch over the sheet's own filters: filters set (changed or added, by id) and filters removed. Filters written by dashboard filter actions are filters too, so a click on a mark that filters another sheet is kept.
- `parameters`: per parameter, the value while the point shows.
- `highlights`: per target sheet, the highlight actions that are on (dashboard points only).

`capturePointState(base, live)` makes one; `applyPointState(base, state)` lays it over the workbook. Raw mark selections aren't kept: they are chart state, not view state, and what they do to other sheets is already in the filters and highlights.

## Live points

The point on screen is drawn from a **scratch editor store** seeded with `applyPointState(workbook, point.state)`. Quick filters, parameter controls and dashboard actions dispatch into that store, never into the workbook. The editor compares what it captures with the point's state: when they differ, the point shows **Changed**, **Update** saves the capture with one undoable command and **Revert** makes a fresh scratch store. The viewer uses the same canvas without Update, so stepping away from a point and back shows it as the story keeps it.

## Motion

Going to another point fades the new one in and slides it 12px from the side the story moved towards: 200 ms, `--ease-out`, transform and opacity only. With reduced motion it only fades.
