# src/dashboard/actions: dashboard actions

Filter, highlight, change parameter, change set values, go to sheet and go to URL ([#28](https://github.com/WesleyVeeningen/Diagram-Maker/issues/28), dashboards-sharing.md §2, architecture.md §4.8). The engine is pure: no React, no DOM, no store. `createActionRunner` is the small stateful hook the dashboard editor (`src/ui/dashboard`) and the read-only viewer (`src/viewer`) both drive.

```
chart select / hover / menu
   └─ describeMarks(view, scene marks, keys) ─► ActionEvent { kind, dashboardId, sheetId, fields, marks }
        └─ runActions(event, workbook) ─► ActionOutcome { workbook, label, highlights, navigate, urls }
             runner: workbook ─► apply()   highlights ─► highlight()   navigate ─► navigate()   urls ─► openUrl()
```

## Using it

```ts
import { createActionRunner } from '../dashboard/actions/index.ts';

const runner = createActionRunner({
  getWorkbook: () => store.getState().workbook,
  // Once per event that changed the spec. transient is true for hover.
  apply: (workbook, { label, transient }) => {
    if (transient) store.setState({ workbook });
    else store.getState().dispatch({ label, apply: () => workbook });
  },
  // Full highlight state per target sheet: Map<sheetId, HighlightMatch[]>
  highlight: (state) => zoneActionState.setState({ highlights: state }),
  navigate: (id) => store.getState().setActive(id),
  openUrl: ({ href }) => window.open(href, '_blank', 'noopener,noreferrer'),
});

runner.run({ kind: 'select', dashboardId, sheetId, fields, marks }); // marks: [] clears
runner.clear({ dashboardId, sheetId }); // same as a select with no marks
runner.menu(dashboardId, sheetId); // menu-run actions to offer for a selection
runner.reset(); // forget highlights (dashboard closed)
```

A chart turns its picked keys into an event with `describeMarks({ columns, rows }, scene.marks, keys)`: `columns` are the query's columns (`View.columns` from the view pipeline), so each value knows its field, date cut and role. A target chart turns the highlight state back into its own keys with `highlightKeys(matches, fields, marks)`; `src/ui/dashboard/zoneActions.ts` does both for the editor and the viewer.

**Viewer.** `createViewerActionRunner(context, { highlight, openUrl })` fits the viewer's hook (`src/viewer/actions.ts`) as it is: `App.tsx` plugs it in with `setViewerActions((context) => createViewerActionRunner(context, …))`. It is typed by shape, so this folder never imports the UI.

## Files

| File           | What it does                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| `types.ts`     | `ActionEvent`, `MarkField`, `ActionMark`, `HighlightMatch`, `ActionOutcome`                              |
| `engine.ts`    | `runActions`: which actions an event runs, in which order, and what they come to                         |
| `filter.ts`    | Filter actions: a `tuples` filter per target sheet, clearing                                             |
| `highlight.ts` | What a selection highlights (`highlightMatch`) and which target marks that is (`highlightKeys`)          |
| `parameter.ts` | Change parameter: field value (or an aggregate of several) into the parameter, checked by `allowedValue` |
| `set.ts`       | Change set values (Assign) and clearing                                                                  |
| `url.ts`       | Go to URL: `<Field>` and `<Parameters.Name>` placeholders, encoding, several values                      |
| `runner.ts`    | `createActionRunner`: runs the engine, keeps highlight state, calls the host                             |
| `viewer.ts`    | `createViewerActionRunner`: the runner behind the viewer's action hook                                   |
| `marks.ts`     | `describeMarks`: from what a chart drew to field values                                                  |
| `edit.ts`      | `newAction`, `saveAction`, `deleteAction`, `actionProblem`, "Use as filter"                              |
| `values.ts`    | Comparing dimension refs, distinct tuples, date parts, aggregating values                                |

## Rules

- **Order.** Parameter, set, filter, go to sheet, highlight, URL; by name within a kind, then by id. A parameter action has changed the workbook before a filter action of the same click runs.
- **Triggers.** An action runs when the event's sheet is one of its sources and its `runOn` matches. Menu actions run when picked from the menu; clearing a selection clears select and menu actions alike. Hover with no marks clears hover actions.
- **Filter.** _All fields_ uses every dimension of the selected marks; _Selected fields_ uses the mapped pairs, keeping each source column's date cut. Fields the target's data source doesn't have are dropped; a target left with none is not touched. The filter is one `tuples` condition (stage `dimension`, `origin.actionId`), so two picked marks keep exactly those two combinations, never the cross product. Tuples are sorted, so the same selection in another order is the same filter and adds no step.
- **Clearing a filter.** Keep: the filter stays. Show all: it is removed. Exclude all: a `tuples` filter with no values (nothing passes). Saving an exclude-all action writes that empty filter right away, so a master-detail target starts empty.
- **Run on single select only** ignores selections of more than one mark.
- **Highlight** matches the source's dimension values (all, selected fields, or one date part across any cut of the same date field) against each target's marks. A target that has none of the fields is not dimmed at all; one that has them but no matching values is dimmed entirely.
- **Parameter.** One distinct value, or the aggregation over all picked marks. Several different values without an aggregation, or a value outside the parameter's type or list, leave it alone. A range snaps the value onto it, like the control does.
- **Set (Assign).** The members become the distinct values of the set's own field on the picked marks. Clearing: keep, remove all (`fixed: []`), or add all, written as the condition `COUNT(field) >= 0`, which every member passes and which stays right when the data changes.
- **URL.** Only `http:`, `https:` and `mailto:` links come out, so a field value can't turn the link into script.
- **Editing.** Changing an action drops the filters it wrote (its targets or fields may have changed). Removing it does too (`removeAction`).

## Undo

Select and menu actions are spec changes and each is one undo step, as dashboards-sharing.md §5.1 says. Hover actions are passed with `transient: true`: the editor shows them without an undo step, the way hovering never lands in the history. Before a click is recorded, the editor takes the hover change off and puts it back afterwards, so no undo snapshot ever holds a hover filter. Highlights are never in the workbook.

After an undo or redo that changes what the action filters hold, and when a dashboard opens, the editor gives each source chart the selection its filters stand for: `sourceSelection(workbook, dashboardId, sheetId)` reads it back from the select-run filters (hover filters and empty ones aren't a selection). So a chart never shows picked marks that no longer filter anything, or misses ones that do.

**Mark keys.** A chart's marks must be told apart by every dimension of the view's level of detail, or two marks share a key and a selection picks both. The view pipeline (`withFullKeys` in `src/ui/canvas/pipeline.ts`) adds the missing detail columns to the key.

Tests: `engine.test.ts` (engine, runner and editing helpers) and `duckdb.test.ts` (every action type against `fixtures/orders.csv` in DuckDB, with numbers worked out from the CSV in plain JS).
