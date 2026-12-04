// Run a command from a dialog. A spec helper that refuses (a name already taken) throws a
// SpecError; the dialog shows its message instead of crashing.
import { useCallback } from 'react';
import { SpecError } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import type { Command } from '../store/editorStore.ts';

export function useRunCommand() {
    const store = useEditorStore();
    return useCallback(
        (command: Command): string | undefined => {
            try {
                store.getState().dispatch(command);
                return undefined;
            } catch (error) {
                if (error instanceof SpecError) return error.message;
                throw error;
            }
        },
        [store],
    );
}
