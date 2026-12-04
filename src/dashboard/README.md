# src/dashboard: dashboard layout

The layout engine for dashboards ([#27](https://github.com/WesleyVeeningen/Diagram-Maker/issues/27), architecture.md §4.8, dashboards-sharing.md §1). Pure functions only: no React, no DOM. The editor that draws it lives in `src/ui/dashboard`.

```
Dashboard (root container tree + floating list + size)
   └─ solveLayout(dashboard, viewport) ─► { canvas, zones: [{ nodeId, item, rect, z, floating }], containers }
gesture ─► tiledTargetAt / previewTiledDrop ─► addTiled / moveToTiled / resizeSplit / ... ─► new Dashboard
```

## Files

| File              | What it does                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `layout/size.ts`  | Fixed, automatic and range sizes; size presets                                                           |
| `layout/solve.ts` | `solveLayout`: container tree → rectangles; `splitLength` for one axis; minimum sizes                    |
| `layout/edit.ts`  | Add, move, remove, float, tile and resize tiles; every edit returns the same object when nothing changed |
| `layout/hit.ts`   | Which tile a drop splits and on which side, and the exact rectangle the dropped tile will take           |
| `workbook.ts`     | `renameDashboard`, `removeDashboard`, `updateDashboardIn`                                                |
| `actions/`        | Dashboard actions (#28): filter, highlight, parameter, set, go to sheet and URL. See `actions/README.md` |

## Rules

- **Splitting.** In a container, fixed tiles take their pixels and fill tiles share the rest by weight (default 1). Distribute evenly ignores both and makes every child the same size.
- **Minimum sizes.** No tile goes under its minimum (a sheet 120 × 90). Fixed tiles give up space first, down to their own minimum. When even the minimums don't fit, an automatic or range canvas grows and scrolls; a fixed canvas overflows and clips.
- **Edges are rounded, not lengths**, so tiles always meet without gaps.
- **Dropping** on a side of a tile: when its container already runs that way the new tile becomes its neighbour and takes half of its space (half the weight, or half the pixels); otherwise the tile is wrapped in a new container. Within 14 px of the canvas edge the drop spans the whole side of the dashboard.
- **Removing** a tile removes containers it leaves empty, and a container left with one child is replaced by that child (which keeps the container's size). The root always stays.
- **Floating** tiles have absolute pixel rectangles; later entries draw on top. Moving one brings it to the front.
- **Resizing** a split keeps pixels per weight, so the seam lands exactly under the pointer and the other tiles don't move.
- The drop preview is the real drop applied to a copy and solved, so the indicator and the result can't disagree.
