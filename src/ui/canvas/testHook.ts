/// <reference lib="dom" />
// Read-only hooks for the e2e tests, set while a browser is automated (navigator.webdriver):
// the pipeline state and the scene the renderer drew, so a test checks what is on screen.
import type { Chart } from '../../render/index.ts';
import type { ViewState } from './pipeline.ts';

export interface ViewTestHook {
    state(): ViewState;
    scene(): Chart['scene'];
    selection(): Chart['selection'];
    svg(): string;
}

declare global {
    interface Window {
        __dmView?: ViewTestHook;
    }
}
