// Renders the data pane dialog that is open, if any, for the data source on screen
import { findField, type DataSource } from '../../spec/index.ts';
import { useEditor } from '../context.ts';
import { BinDialog } from './BinDialog.tsx';
import { closeDialog, useDialogUi } from './dialogState.ts';
import { GroupDialog } from './GroupDialog.tsx';
import { ParameterDialog } from './ParameterDialog.tsx';
import { SetDialog } from './SetDialog.tsx';

export function DialogHost({ dataSource }: { dataSource: DataSource }) {
    const open = useDialogUi((s) => s.open);
    const parameters = useEditor((s) => s.workbook.parameters);
    if (!open) return null;

    if (open.kind === 'parameter') {
        const parameter = parameters.find((p) => p.id === open.parameter);
        return (
            <ParameterDialog parameters={parameters} parameter={parameter} onClose={closeDialog} />
        );
    }

    const of = findField(dataSource, open.of);
    const field = open.field ? findField(dataSource, open.field) : undefined;
    if (!of) return null;
    const common = { dataSource, of, parameters, onClose: closeDialog };

    switch (open.kind) {
        case 'bin':
            return <BinDialog {...common} bin={field?.source === 'bin' ? field : undefined} />;
        case 'group':
            return (
                <GroupDialog {...common} group={field?.source === 'group' ? field : undefined} />
            );
        case 'set': {
            const combineWith = open.combineWith
                ? findField(dataSource, open.combineWith)
                : undefined;
            return (
                <SetDialog
                    {...common}
                    set={field?.source === 'set' ? field : undefined}
                    combineWith={combineWith?.source === 'set' ? combineWith : undefined}
                />
            );
        }
    }
}
