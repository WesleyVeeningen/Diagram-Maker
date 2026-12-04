// Opening the calc editor from the data pane: the "Create calculated field" button, and a
// double-click (or F2) on a calculated field to edit it.
import { useState } from 'react';
import type { DataSource } from '../../spec/index.ts';
import { CalcEditorDialog } from './CalcEditorDialog.tsx';

export function useCalcEditor(dataSource: DataSource) {
    // undefined: closed. null: creating. A field id: editing that calc.
    const [editing, setEditing] = useState<string | null | undefined>(undefined);
    const field = dataSource.fields.find((candidate) => candidate.id === editing);

    const dialog =
        editing === undefined ? null : (
            <CalcEditorDialog
                // A different calc is a fresh dialog
                key={editing ?? 'new'}
                dataSource={dataSource}
                field={field?.source === 'calc' ? field : undefined}
                onClose={() => setEditing(undefined)}
            />
        );

    return {
        create: () => setEditing(null),
        edit: (fieldId: string) => setEditing(fieldId),
        dialog,
    };
}
