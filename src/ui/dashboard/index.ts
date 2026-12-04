// The dashboard editor (#27): pane, canvas, tiles and drop feedback. The layout itself is
// solved by src/dashboard/layout; this folder only draws it and turns gestures into commands.
export { DashboardEditor } from './DashboardEditor.tsx';
export { NewDashboardButton, WorkbookTab } from './WorkbookTab.tsx';
export { WorkbookFiles } from './WorkbookFiles.tsx';
export { onZoneMarkEvent, zoneSelection, type ZoneMarkEvent } from './events.ts';
export { createSharedQuery, type SharedQuery } from './queryCache.ts';
