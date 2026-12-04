// A modal dialog on the native <dialog>: the browser traps focus, Escape closes it and it
// sits in the top layer above the chart. Enter in a field submits the form.
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Icon } from '../shell/Icon.tsx';

interface DialogProps {
    title: string;
    // The primary button: "Create", "Save"
    submitLabel: string;
    // Why submitting isn't possible yet, shown next to the buttons
    problem?: string;
    // What went wrong last time, in the same place. Unlike a problem, it doesn't block a retry.
    error?: string;
    onSubmit(): void;
    onClose(): void;
    children: ReactNode;
    wide?: boolean;
    testId?: string;
}

export function Dialog({
    title,
    submitLabel,
    problem,
    error,
    onSubmit,
    onClose,
    children,
    wide,
    testId,
}: DialogProps) {
    const ref = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const closeRef = useRef(onClose);
    useEffect(() => {
        closeRef.current = onClose;
    });

    useEffect(() => {
        const dialog = ref.current;
        if (!dialog) return;
        // jsdom has no showModal
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        // Focus the first input rather than the close button
        dialog.querySelector<HTMLElement>('input, select, textarea')?.focus();
        const onCancel = (event: Event) => {
            event.preventDefault();
            closeRef.current();
        };
        dialog.addEventListener('cancel', onCancel);
        return () => {
            dialog.removeEventListener('cancel', onCancel);
            if (dialog.open && typeof dialog.close === 'function') dialog.close();
        };
    }, []);

    function submit(event: { preventDefault(): void }) {
        event.preventDefault();
        if (!problem) onSubmit();
    }

    return (
        <dialog
            ref={ref}
            className={wide ? 'dm-pane-dialog is-wide' : 'dm-pane-dialog'}
            aria-labelledby={titleId}
            data-testid={testId}
            // A press on the backdrop (the dialog element itself, outside the form) closes it
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <form className="dm-pane-dialog-form" onSubmit={submit} noValidate>
                <header className="dm-pane-dialog-head">
                    <h2 id={titleId}>{title}</h2>
                    <button
                        type="button"
                        className="dm-btn is-icon"
                        aria-label="Close"
                        onClick={onClose}
                    >
                        <Icon name="close" size={14} />
                    </button>
                </header>
                <div className="dm-pane-dialog-body">{children}</div>
                <footer className="dm-pane-dialog-foot">
                    <p className="dm-pane-dialog-problem" role="status">
                        {problem ?? error ?? ''}
                    </p>
                    <button type="button" className="dm-btn" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="submit"
                        className="dm-btn is-primary"
                        aria-disabled={problem ? true : undefined}
                    >
                        {submitLabel}
                    </button>
                </footer>
            </form>
        </dialog>
    );
}

// A labeled row of a dialog form
export function FormRow({
    label,
    htmlFor,
    hint,
    children,
}: {
    label: string;
    htmlFor?: string;
    hint?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className="dm-form-row">
            <label className="dm-form-label" htmlFor={htmlFor}>
                {label}
            </label>
            <div className="dm-form-control">
                {children}
                {hint ? <p className="dm-form-hint">{hint}</p> : null}
            </div>
        </div>
    );
}
