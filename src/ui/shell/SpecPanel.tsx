// Debug panel: the spec as JSON, for the sheet on screen or the whole workbook.
import { useState } from 'react';
import { useEditor } from '../context.ts';
import { Icon } from './Icon.tsx';

export function SpecPanel({ onClose }: { onClose(): void }) {
    const [scope, setScope] = useState<'sheet' | 'workbook'>('sheet');
    const workbook = useEditor((s) => s.workbook);
    const activeId = useEditor((s) => s.activeId);
    const shown = scope === 'sheet' ? workbook.sheets.find((s) => s.id === activeId) : workbook;

    return (
        <aside className="dm-spec" aria-label="Spec">
            <header className="dm-spec-head">
                <h2 className="dm-caps">Spec</h2>
                <div className="dm-segmented" role="radiogroup" aria-label="Show">
                    {(['sheet', 'workbook'] as const).map((value) => (
                        <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={scope === value}
                            onClick={() => setScope(value)}
                        >
                            {value === 'sheet' ? 'Sheet' : 'Workbook'}
                        </button>
                    ))}
                </div>
                <button
                    type="button"
                    className="dm-btn is-icon"
                    aria-label="Close spec"
                    onClick={onClose}
                >
                    <Icon name="close" />
                </button>
            </header>
            <pre className="dm-spec-json" data-testid="spec-json" tabIndex={0}>
                {JSON.stringify(shown ?? null, null, 2)}
            </pre>
        </aside>
    );
}
