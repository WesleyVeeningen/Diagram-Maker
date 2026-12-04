// Form pieces the analytics dialogs share: a labelled field, a checkbox, the scope switch.
import type { ReactNode } from 'react';
import { scopeLabels } from './catalog.ts';

export function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="dm-an-field">
            <span className="dm-an-label">{label}</span>
            {children}
        </label>
    );
}

export function ScopeField({
    scope,
    onChange,
}: {
    scope: 'table' | 'pane' | 'cell';
    onChange(scope: 'table' | 'pane' | 'cell'): void;
}) {
    return (
        <fieldset className="dm-an-section">
            <legend className="dm-an-label">Scope</legend>
            <div className="dm-segmented" role="radiogroup" aria-label="Scope">
                {(['table', 'pane', 'cell'] as const).map((option) => (
                    <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={scope === option}
                        onClick={() => onChange(option)}
                    >
                        {scopeLabels[option]}
                    </button>
                ))}
            </div>
        </fieldset>
    );
}

export function Check({
    checked,
    label,
    onChange,
}: {
    checked: boolean;
    label: string;
    onChange(checked: boolean): void;
}) {
    return (
        <label className="dm-an-check">
            <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
            {label}
        </label>
    );
}
