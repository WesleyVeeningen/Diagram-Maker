// The app: the editor on a DuckDB-WASM data session, or the read-only viewer when the
// address is a viewer link (?wb= or #spec=, see src/viewer). DuckDB only starts when the
// landing or the viewer asks for it, so the first paint never waits on it.
import { useEffect, useState } from 'react';
import { createViewerActionRunner } from './dashboard/actions/index.ts';
import { createEngine } from './data/index.ts';
import { createDataSession } from './ui/canvas/index.ts';
import { zoneActionState } from './ui/dashboard/events.ts';
import { EditorShell } from './ui/index.ts';
import {
    parquetExporter,
    readViewerSource,
    ShareContext,
    sharedEngine,
    setViewerActions,
    ViewerApp,
} from './viewer/index.ts';

// Dashboard actions (#28) in the viewer: highlights go where the charts read them
setViewerActions((context) =>
    createViewerActionRunner(context, {
        highlight: (highlights) => zoneActionState.setState({ highlights }),
        // The viewer has nothing unsaved, so "same tab" may leave the page
        openUrl: ({ href, target }) => {
            if (target.mode === 'sameTab') window.location.assign(href);
            else window.open(href, '_blank', 'noopener,noreferrer');
        },
    }),
);

function Editor() {
    // One engine for the editor's views and for Share's .dmwx export
    const [engine] = useState(() => sharedEngine(() => createEngine()));
    const [session] = useState(() => createDataSession(engine));
    const [share] = useState(() => ({ exportData: parquetExporter(engine) }));
    return (
        <ShareContext.Provider value={share}>
            <EditorShell session={session} />
        </ShareContext.Provider>
    );
}

export default function App() {
    const [source] = useState(() => readViewerSource(window.location));

    // A new #spec= pasted into the address bar only changes the hash: open it
    useEffect(() => {
        const onHashChange = () => {
            if (source || readViewerSource(window.location)) window.location.reload();
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, [source]);

    if (source) return <ViewerApp source={source} startEngine={() => createEngine()} />;
    return <Editor />;
}
