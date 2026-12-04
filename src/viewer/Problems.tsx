// What validate() found when a workbook was opened: a button with the count, and the list
// under it. Used by the viewer and by the editor's Open (src/ui/dashboard/WorkbookFiles).
import { useState } from 'react';
import type { Diagnostic } from '../spec/index.ts';
import './viewer.css';

export function Problems({ diagnostics, testId }: { diagnostics: Diagnostic[]; testId?: string }) {
    const [open, setOpen] = useState(false);
    if (diagnostics.length === 0) return null;
    const errors = diagnostics.filter((d) => d.severity === 'error').length;
    return (
        <div
            className="dm-viewer-problems"
            onKeyDown={(event) => {
                if (event.key === 'Escape' && open) {
                    event.stopPropagation();
                    setOpen(false);
                }
            }}
        >
            <button
                type="button"
                className="dm-btn"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                data-testid={testId}
            >
                <span className="dm-viewer-dot" data-severity={errors > 0 ? 'error' : 'warning'} />
                {diagnostics.length === 1 ? '1 problem' : `${diagnostics.length} problems`}
            </button>
            {open ? (
                <ul
                    className="dm-viewer-problem-list"
                    role="status"
                    data-testid={testId && `${testId}-list`}
                >
                    {diagnostics.map((d, i) => (
                        <li key={i} data-severity={d.severity}>
                            {d.message}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
