// React access to the editor store. The store itself (src/ui/store) knows nothing of React.
import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import type { EditorState, EditorStore } from './store/editorStore.ts';

export const EditorContext = createContext<EditorStore | null>(null);

export function useEditorStore(): EditorStore {
    const store = useContext(EditorContext);
    if (!store) throw new Error('useEditorStore needs an <EditorProvider> above it');
    return store;
}

// Subscribe to one slice of the editor state
export function useEditor<T>(selector: (state: EditorState) => T): T {
    return useStore(useEditorStore(), selector);
}
