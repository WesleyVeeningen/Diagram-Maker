// Which data pane dialog is open. Ephemeral UI state: never saved, never undone.
import { create } from 'zustand';
import type { Id } from '../../spec/index.ts';

export type OpenDialog =
    // `of` is the field the new bins, group or set is made from; `field` an existing one
    | { kind: 'bin'; of: Id; field?: Id }
    | { kind: 'group'; of: Id; field?: Id }
    | { kind: 'set'; of: Id; field?: Id; combineWith?: Id }
    | { kind: 'parameter'; parameter?: Id };

interface DialogUi {
    open?: OpenDialog;
    // Where focus goes back to when the dialog closes
    returnFocus?: HTMLElement | null;
}

export const useDialogUi = create<DialogUi>()(() => ({}));

export function openDialog(open: OpenDialog) {
    const active = document.activeElement;
    useDialogUi.setState({
        open,
        returnFocus: active instanceof HTMLElement ? active : null,
    });
}

export function closeDialog() {
    const { returnFocus } = useDialogUi.getState();
    useDialogUi.setState({ open: undefined, returnFocus: undefined });
    if (returnFocus?.isConnected) returnFocus.focus();
}
