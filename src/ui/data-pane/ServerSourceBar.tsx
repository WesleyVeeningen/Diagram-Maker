// The line at the top of the data pane for a database source (#32): where the data comes
// from, Refresh extract, and, in live mode, why a view ran on an extract instead.
import { useState } from 'react';
import type { DataSource } from '../../spec/index.ts';
import { useDataSession, useDataSessionState } from '../canvas/session.ts';
import { useEditorStore } from '../context.ts';
import type { Command } from '../store/editorStore.ts';
import './data-pane.css';

// Swaps in the refreshed data source: a new object, so no view shows cached old rows
function refreshCommand(next: DataSource): Command {
    return {
        label: `Refresh ${next.name}`,
        apply: (workbook) => ({
            ...workbook,
            dataSources: workbook.dataSources.map((d) => (d.id === next.id ? next : d)),
        }),
    };
}

export function ServerSourceBar({ dataSource }: { dataSource: DataSource }) {
    const session = useDataSession();
    const store = useEditorStore();
    const notice = useDataSessionState((s) => s.liveNotices?.[dataSource.id]);
    const busy = useDataSessionState((s) => s.status === 'loading');
    const [error, setError] = useState<string>();
    const connection = dataSource.connection;
    if (connection.kind !== 'server') return null;

    async function refresh() {
        if (!session.server) return;
        setError(undefined);
        const next = await session.server.refresh(dataSource);
        if (next) store.getState().dispatch(refreshCommand(next));
        else setError(session.state.getState().error ?? 'Could not refresh the extract');
    }

    return (
        <div className="dm-source" data-testid="server-source">
            <div className="dm-source-line">
                <span
                    className="dm-source-name"
                    title={`${connection.server} · ${connection.database}`}
                >
                    {connection.table}
                </span>
                <span className="dm-source-mode" data-testid="server-source-mode">
                    {connection.mode === 'live' ? 'Live' : 'Extract'}
                </span>
                {connection.mode === 'extract' && session.server ? (
                    <button
                        type="button"
                        className="dm-btn dm-source-refresh"
                        onClick={() => void refresh()}
                        aria-disabled={busy || undefined}
                        disabled={busy}
                        data-testid="refresh-extract"
                    >
                        {busy ? 'Refreshing…' : 'Refresh extract'}
                    </button>
                ) : null}
            </div>
            {notice || error ? (
                <p className="dm-source-notice" role="status" data-testid="server-source-notice">
                    {error ?? notice}
                </p>
            ) : null}
        </div>
    );
}
