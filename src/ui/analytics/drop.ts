// Ending a drag: run the drop's command, or nothing when it lands outside a target.
import type { EditorStore } from '../store/editorStore.ts';
import { dropCommand, editAfterDrop, type DropTarget } from './catalog.ts';
import { targetKey, useAnalyticsUi } from './uiState.ts';

export function endDrag(store: EditorStore, target?: DropTarget) {
    const { drag, zones } = useAnalyticsUi.getState();
    useAnalyticsUi.setState({ drag: undefined });
    document.documentElement.classList.remove('dm-dragging');
    if (!drag || !zones) return false;
    const key = target ? targetKey(target) : drag.over;
    const found = zones.targets.find((t) => targetKey(t.target) === key);
    if (!found || found.disabled) return false;

    const command = dropCommand(drag.item, found.target, zones.context);
    if (!command || !store.getState().dispatch(command)) return false;

    // A constant or custom item opens its dialog, the drop already made it one undo step
    if (editAfterDrop.has(drag.item.key) && found.target.kind === 'axis') {
        const sheet = store.getState().workbook.sheets.find((s) => s.id === zones.context.sheet.id);
        const added = sheet?.analytics.at(-1);
        if (added) useAnalyticsUi.setState({ editing: added.id });
    }
    return true;
}

export function cancelDrag() {
    useAnalyticsUi.setState({ drag: undefined });
    document.documentElement.classList.remove('dm-dragging');
}
