/// <reference lib="dom" />
// Read-only hooks for the e2e tests, set while a browser is automated (navigator.webdriver):
// the solved layout on screen and, per zone, the pipeline state and the scene its chart
// drew, so a test checks what is on screen.
import type { SolvedLayout } from '../../dashboard/index.ts';
import type { Chart } from '../../render/index.ts';
import type { ViewState } from '../canvas/pipeline.ts';
import type { EditorStore } from '../store/editorStore.ts';

export interface ZoneTestHook {
    sheetId: string;
    state(): ViewState;
    scene(): Chart['scene'];
    // The chart's selected mark keys (editor zones)
    selection?(): Chart['selection'];
    // The keys dashboard actions highlight on it (editor zones)
    highlight?(): Chart['selection'];
}

export interface DashboardTestHook {
    layout(): SolvedLayout | null;
    zones: Map<string, ZoneTestHook>;
}

declare global {
    interface Window {
        __dmDashboard?: DashboardTestHook;
        // The editor store, so a test can make a spec change the UI doesn't offer yet
        __dmEditor?: EditorStore;
    }
}

export const testing = typeof navigator !== 'undefined' && navigator.webdriver === true;

// The one hook object; zones add and remove themselves
export function dashboardHook(): DashboardTestHook | undefined {
    if (!testing) return undefined;
    window.__dmDashboard ??= { layout: () => null, zones: new Map() };
    return window.__dmDashboard;
}
