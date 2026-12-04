// The calculated field dialog: a name, the formula with highlighting, autocomplete and
// inline errors, and Save. Saving runs one store command (create or edit), so it is one
// undo step and the field appears in the data pane, ready to drag.
//
// A modal, centred, so it scales in from the centre (200ms, ease-out, from 0.97). It closes
// on Escape, Cancel or a click outside when nothing was changed, and gives focus back to
// whatever opened it. Keys stay inside: the editor's window shortcuts don't fire behind it.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { SpecError, type CalcField, type DataSource } from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { modKey } from '../shortcuts.ts';
import { analyzeFormula, defaultName, lineAndColumn, nameProblem } from './analyze.ts';
import { createCalcCommand, editCalcCommand } from './commands.ts';
import { FormulaEditor } from './FormulaEditor.tsx';
import './calc-editor.css';

export interface CalcEditorDialogProps {
    dataSource: DataSource;
    // The calc to edit; without it the dialog creates a new one
    field?: CalcField;
    onClose(): void;
}

const levelNames = {
    constant: 'constant',
    row: 'row-level',
    aggregate: 'aggregate',
    viewLod: 'level of detail',
    tableCalc: 'table calculation',
};

const FOCUSABLE = 'button:not(:disabled), input, textarea, [tabindex]:not([tabindex="-1"])';

export function CalcEditorDialog({ dataSource, field, onClose }: CalcEditorDialogProps) {
    const store = useEditorStore();
    const parameters = useEditor((s) => s.workbook.parameters);
    const [name, setName] = useState(() => field?.name ?? defaultName(dataSource));
    const [formula, setFormula] = useState(field?.formula ?? '');
    const [saveError, setSaveError] = useState<string>();
    const dialogRef = useRef<HTMLDivElement>(null);
    const nameRef = useRef<HTMLInputElement>(null);
    const formulaRef = useRef<HTMLTextAreaElement>(null);
    const titleId = useId();
    const formulaLabelId = useId();
    const errorsId = useId();

    const env = useMemo(
        () => ({ dataSource, parameters, fieldId: field?.id }),
        [dataSource, parameters, field?.id],
    );
    const completionEnv = useMemo(
        () => ({ fields: dataSource.fields, parameters, fieldId: field?.id }),
        [dataSource.fields, parameters, field?.id],
    );
    const analysis = useMemo(() => analyzeFormula(formula, env), [formula, env]);
    const errors = analysis.diagnostics.filter((d) => d.severity === 'error');
    const nameError = nameProblem(name, dataSource, field?.id);
    const canSave = !nameError && analysis.shape !== undefined;
    const dirty =
        name !== (field?.name ?? defaultName(dataSource)) || formula !== (field?.formula ?? '');

    // A new calc starts on its name, selected, so typing replaces it. An edit starts in the
    // formula. Focus goes back to the opener on close.
    useEffect(() => {
        const opener = document.activeElement as HTMLElement | null;
        if (field) {
            const textarea = formulaRef.current;
            textarea?.focus();
            textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
        } else {
            nameRef.current?.select();
        }
        return () => opener?.focus?.();
    }, [field]);

    function save() {
        if (!canSave || !analysis.shape) return;
        const draft = { name: name.trim(), formula, shape: analysis.shape };
        const command = field
            ? editCalcCommand(dataSource.id, field.id, draft)
            : createCalcCommand(dataSource.id, draft);
        try {
            store.getState().dispatch(command);
            onClose();
        } catch (error) {
            if (!(error instanceof SpecError)) throw error;
            setSaveError(error.message);
        }
    }

    // Select an error's span in the formula
    function showError(from: number, to: number) {
        const textarea = formulaRef.current;
        if (!textarea) return;
        textarea.focus();
        textarea.setSelectionRange(from, Math.max(from, to));
    }

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        event.stopPropagation();
        if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
        } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            save();
        } else if (event.key === 'Tab') {
            // Keep focus inside the dialog
            const nodes = [...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        }
    }

    let status: { tone: 'good' | 'error' | 'idle'; text: string };
    if (formula.trim() === '') {
        status = { tone: 'idle', text: 'Type a formula, like SUM([Profit]) / SUM([Sales])' };
    } else if (errors.length > 0) {
        status = {
            tone: 'error',
            text: errors.length === 1 ? '1 problem' : `${errors.length} problems`,
        };
    } else {
        const shape = analysis.shape!;
        const level = levelNames[analysis.level ?? 'row'];
        status = { tone: 'good', text: `Valid · ${level} ${shape.dataType} ${shape.role}` };
    }

    return createPortal(
        <div
            className="dm-dialog-backdrop"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !dirty) onClose();
            }}
        >
            <div
                ref={dialogRef}
                className="dm-dialog dm-calc"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid="calc-editor"
                onKeyDown={onKeyDown}
            >
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <header className="dm-dialog-head">
                        <h2 id={titleId} className="dm-dialog-title">
                            {field ? 'Edit calculated field' : 'Create calculated field'}
                        </h2>
                        <button
                            type="button"
                            className="dm-btn is-icon"
                            aria-label="Close"
                            onClick={onClose}
                        >
                            <Icon name="close" />
                        </button>
                    </header>

                    <div className="dm-calc-body">
                        <label className="dm-calc-name">
                            <span className="dm-calc-label">Name</span>
                            <input
                                ref={nameRef}
                                value={name}
                                onChange={(event) => {
                                    setName(event.target.value);
                                    setSaveError(undefined);
                                }}
                                aria-invalid={nameError !== undefined}
                                data-testid="calc-name"
                            />
                        </label>
                        {nameError && name.trim() !== '' ? (
                            <p className="dm-calc-name-error" role="status">
                                {nameError}
                            </p>
                        ) : null}

                        <span id={formulaLabelId} className="dm-calc-label">
                            Formula
                        </span>
                        <FormulaEditor
                            value={formula}
                            onChange={setFormula}
                            diagnostics={analysis.diagnostics}
                            env={completionEnv}
                            onSubmit={save}
                            textareaRef={formulaRef}
                            labelledBy={formulaLabelId}
                            describedBy={errors.length > 0 ? errorsId : undefined}
                        />

                        {errors.length > 0 ? (
                            <ul id={errorsId} className="dm-calc-errors" data-testid="calc-errors">
                                {errors.map((error, index) => {
                                    const at = lineAndColumn(formula, error.from);
                                    return (
                                        <li key={index}>
                                            <button
                                                type="button"
                                                className="dm-calc-error"
                                                onClick={() => showError(error.from, error.to)}
                                            >
                                                <span
                                                    className="dm-calc-error-dot"
                                                    aria-hidden="true"
                                                />
                                                <span className="dm-calc-error-text">
                                                    {error.message}
                                                </span>
                                                <span className="dm-calc-error-at">
                                                    {at.line}:{at.column}
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        ) : null}
                        {saveError ? (
                            <p className="dm-calc-name-error" role="alert">
                                {saveError}
                            </p>
                        ) : null}
                    </div>

                    <footer className="dm-dialog-foot">
                        <p
                            className={`dm-calc-status is-${status.tone}`}
                            role="status"
                            data-testid="calc-status"
                        >
                            {status.tone === 'good' ? <Icon name="check" size={12} /> : null}
                            {status.text}
                        </p>
                        <button type="button" className="dm-btn" onClick={onClose}>
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="dm-btn is-primary"
                            disabled={!canSave}
                            title={`Save (${modKey}↵)`}
                            data-testid="calc-save"
                        >
                            {field ? 'Save' : 'Create'}
                        </button>
                    </footer>
                </form>
            </div>
        </div>,
        document.body,
    );
}
