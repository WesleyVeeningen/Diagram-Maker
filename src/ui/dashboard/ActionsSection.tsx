// The Actions section of the dashboard pane: every action on the dashboard, a way to add
// one of each kind, and edit or remove. Editing opens ActionDialog.
import { useState } from 'react';
import {
    ACTION_KINDS,
    deleteAction,
    newAction,
    sortActions,
    type ActionKind,
} from '../../dashboard/actions/index.ts';
import type { Action, Dashboard, Workbook } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { ActionDialog } from './ActionDialog.tsx';
import { dashboardCommand } from './commands.ts';

const runOnText: Record<Action['runOn'], string> = {
    hover: 'on hover',
    select: 'on select',
    menu: 'from the menu',
};

function kindLabel(kind: ActionKind) {
    return ACTION_KINDS.find((k) => k.kind === kind)!.label;
}

export function ActionsSection({
    dashboard,
    workbook,
}: {
    dashboard: Dashboard;
    workbook: Workbook;
}) {
    const store = useEditorStore();
    const [editing, setEditing] = useState<{ action: Action; isNew: boolean } | null>(null);
    const actions = sortActions(dashboard.actions);

    return (
        <section className="dm-dash-section" aria-labelledby="dash-actions">
            <h2 id="dash-actions" className="dm-caps">
                Actions <span className="dm-count">{dashboard.actions.length}</span>
            </h2>
            {actions.length === 0 ? (
                <p className="dm-dash-note">
                    Make a click or hover in one sheet filter or highlight the others.
                </p>
            ) : (
                <ul className="dm-dash-list" data-testid="action-list">
                    {actions.map((action) => (
                        <li key={action.id} className="dm-action-row">
                            <button
                                type="button"
                                className="dm-action-open"
                                data-testid={`action-${action.id}`}
                                onClick={() => setEditing({ action, isNew: false })}
                            >
                                <span className="dm-action-name">{action.name}</span>
                                <span className="dm-action-meta">
                                    {kindLabel(action.kind)} {runOnText[action.runOn]}
                                </span>
                            </button>
                            <button
                                type="button"
                                className="dm-btn is-icon"
                                aria-label={`Remove ${action.name}`}
                                onClick={() =>
                                    store.getState().dispatch({
                                        ...dashboardCommand(
                                            dashboard.id,
                                            `Remove action ${action.name}`,
                                            (d) => d,
                                        ),
                                        apply: (wb) => deleteAction(wb, dashboard.id, action.id),
                                    })
                                }
                            >
                                <Icon name="close" size={12} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <div className="dm-select">
                <select
                    aria-label="Add action"
                    data-testid="add-action"
                    value=""
                    onChange={(event) => {
                        const kind = event.target.value as ActionKind;
                        if (!kind) return;
                        setEditing({ action: newAction(workbook, dashboard, kind), isNew: true });
                    }}
                >
                    <option value="">Add action…</option>
                    {ACTION_KINDS.map(({ kind, label }) => (
                        <option key={kind} value={kind}>
                            {label}
                        </option>
                    ))}
                </select>
            </div>
            {editing ? (
                <ActionDialog
                    key={editing.action.id}
                    workbook={workbook}
                    dashboard={dashboard}
                    initial={editing.action}
                    isNew={editing.isNew}
                    onClose={() => setEditing(null)}
                />
            ) : null}
        </section>
    );
}
