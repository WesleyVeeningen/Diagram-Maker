# Data pane: parameters, groups, sets, bins and hierarchies (#25)

What the data pane adds on top of the field list in `src/ui/shell/DataPane.tsx`. Every change is
a store `Command` (`commands.ts`), so undo and redo work. The engine is `src/calc/params`.

| File                                             | What it is                                                                  |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| `FieldActions.tsx`, `Menu.tsx`                   | The "⋯" button and right-click menu on a field: Bins, Group, Set, hierarchy |
| `BinDialog.tsx`                                  | Size (number or parameter), with a suggested size from the field's range    |
| `GroupDialog.tsx`                                | Tick members, name the group, repeat; "Other" for the rest                  |
| `SetDialog.tsx`                                  | Members, Condition (by an aggregate or a formula) or Top N; combined sets   |
| `ParameterDialog.tsx`                            | Name, data type, all / list / range values and the current value            |
| `ParameterControls.tsx`                          | The parameter cards next to the view: slider, list, toggle or text field    |
| `FieldTree.tsx`, `tree.ts`                       | Hierarchy folders in the field list, and the Parameters section             |
| `hierarchyDrop.ts`                               | Drop a dimension onto another to make a hierarchy (hooked into `DragLayer`) |
| `DrillToggle.tsx`                                | "+" / "−" at the front of a pill on a drill path                            |
| `HeaderDrill.tsx`                                | The same on a row or column header in the view, on hover                    |
| `Dialog.tsx`, `DialogHost.tsx`, `dialogState.ts` | A native `<dialog>`, and which one is open                                  |
| `members.ts`                                     | Reads a field's members and range through the compiler and the data session |
| `ConnectServerDialog.tsx`                        | Connect to Postgres (#32): server and login, then schema, table and mode    |
| `ServerSourceBar.tsx`                            | A database source's table and mode, Refresh extract, live-mode notices      |

Styles live in `data-pane.css` and use the semantic tokens only. Dialogs scale in from 0.97
with `--ease-out`; menus opened with the keyboard don't animate.

E2E: `tests/e2e/params.spec.ts` (histogram, date and geo drill, parameter Top N).
