// The + / − at the front of a pill that is part of a drill path (a date, or a field in a
// hierarchy): + adds the next level after the pill, − takes the deeper levels away.
import type { Id } from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { drillCommand } from './commands.ts';

export function DrillToggle({
    sheetId,
    pillId,
    title,
}: {
    sheetId: Id;
    pillId: Id;
    title: string;
}) {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const drill = drillCommand(workbook, sheetId, pillId, title);
    if (!drill) return null;
    const down = drill.control === 'down';
    return (
        <button
            type="button"
            className="dm-drill"
            aria-label={`${down ? 'Drill down' : 'Drill up'} on ${title}`}
            title={down ? 'Drill down' : 'Drill up'}
            data-testid="drill"
            data-drill={drill.control}
            // The pill is draggable and opens a menu on click: the toggle does neither
            onPointerDown={(event) => event.stopPropagation()}
            // Enter and Space would start a keyboard drag of the row or pill
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
            }}
            onClick={(event) => {
                event.stopPropagation();
                store.getState().dispatch(drill.command);
            }}
        >
            <Icon name={down ? 'plus' : 'minus'} size={10} />
        </button>
    );
}
