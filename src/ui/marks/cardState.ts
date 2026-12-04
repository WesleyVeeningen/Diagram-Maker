// Which Marks card is open, per sheet. Plain UI state: not in the spec, not in undo.
// The drag layer reads it too, so a field dropped on Color lands on the card on screen.
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { Id, Sheet } from '../../spec/index.ts';

// 'all' is the first card. Any other value is the id of a measure pill on Rows or Columns.
export type CardTab = 'all' | Id;

interface CardState {
    tabs: Record<Id, CardTab>;
    setTab(sheetId: Id, tab: CardTab): void;
}

export const cardStore = createStore<CardState>()((set) => ({
    tabs: {},
    setTab: (sheetId, tab) => set((state) => ({ tabs: { ...state.tabs, [sheetId]: tab } })),
}));

export function useCardTab(sheetId: Id): CardTab {
    return useStore(cardStore, (state) => state.tabs[sheetId] ?? 'all');
}

// The layer that edits on the open card go to. A measure tab without its own card falls
// back to the first card, like an undo that took the measure's card away.
export function activeLayerId(sheet: Sheet, tab = cardStore.getState().tabs[sheet.id]): Id {
    const own = tab && tab !== 'all' && sheet.layers.find((layer) => layer.pillId === tab);
    return own ? own.id : sheet.layers[0].id;
}
