// Keyboard shortcuts for the editor (docs/recon/dashboards-sharing.md §6.1).
// Mod is Cmd on a Mac and Ctrl elsewhere.
import type { EditorStore } from './store/editorStore.ts';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const modKey = isMac ? '⌘' : 'Ctrl+';

// Text fields keep their own undo
function isTyping(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.matches('input, textarea, select');
}

export type ShortcutAction = 'undo' | 'redo';

export function shortcutFor(event: KeyboardEvent): ShortcutAction | undefined {
    if (isTyping(event.target)) return undefined;
    const mod = event.metaKey || event.ctrlKey;
    if (!mod || event.altKey) return undefined;
    const key = event.key.toLowerCase();
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    // Ctrl+Y is redo on Windows and Linux
    if (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo';
    return undefined;
}

// Listen on the window. Returns a function that stops listening.
export function bindShortcuts(target: Window, store: EditorStore): () => void {
    function onKeyDown(event: KeyboardEvent) {
        const action = shortcutFor(event);
        if (!action) return;
        event.preventDefault();
        if (action === 'undo') store.getState().undo();
        else store.getState().redo();
    }
    target.addEventListener('keydown', onKeyDown);
    return () => target.removeEventListener('keydown', onKeyDown);
}
