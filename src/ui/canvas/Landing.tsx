// Before any data is open: the landing in the work area, the Connect list in the data pane,
// and the overlay that shows a file can be dropped anywhere.
import { useEffect, useId, useState } from 'react';
import { ACCEPTED_FILES } from '../../data/index.ts';
import { ConnectServerDialog } from '../data-pane/ConnectServerDialog.tsx';
import { Icon } from '../shell/Icon.tsx';
import { useOpenFile, useWindowFileDrop } from './files.ts';
import { useDataSession, useDataSessionState } from './session.ts';

interface OpenFileButtonProps {
    label: string;
    primary?: boolean;
    testId: string;
}

// A real file input under a button-looking label: keyboard, screen readers and the e2e
// tests (setInputFiles) all get the browser's own file picker
function OpenFileButton({ label, primary, testId }: OpenFileButtonProps) {
    const openFile = useOpenFile();
    const busy = useDataSessionState((s) => s.status === 'loading');
    const id = useId();
    return (
        <label
            htmlFor={id}
            className={primary ? 'dm-btn is-primary dm-file-button' : 'dm-btn dm-file-button'}
            aria-disabled={busy}
        >
            {label}
            <input
                id={id}
                type="file"
                accept={ACCEPTED_FILES}
                className="dm-visually-hidden"
                disabled={busy}
                data-testid={testId}
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    // Clear it, so choosing the same file again still fires a change
                    event.target.value = '';
                    if (file) void openFile(file);
                }}
            />
        </label>
    );
}

function OpenStatus() {
    const status = useDataSessionState((s) => s.status);
    const fileName = useDataSessionState((s) => s.fileName);
    const error = useDataSessionState((s) => s.error);
    if (status === 'loading') {
        return (
            <p className="dm-landing-status" role="status">
                Opening {fileName}…
            </p>
        );
    }
    if (status === 'error') {
        return (
            <p className="dm-landing-error" role="alert">
                Could not open {fileName}. {error}
            </p>
        );
    }
    return <p className="dm-landing-status" role="status" />;
}

export function Landing() {
    const session = useDataSession();
    const busy = useDataSessionState((s) => s.status === 'loading');

    // DuckDB takes a moment to start: begin while the person looks for their file
    useEffect(() => {
        if (typeof Worker !== 'undefined') session.warmUp();
    }, [session]);

    return (
        <main className="dm-landing" aria-labelledby="landing-title" data-testid="landing">
            <div className="dm-landing-card" data-busy={busy}>
                <span className="dm-landing-glyph" aria-hidden="true">
                    <Icon name="table" size={20} />
                </span>
                <h2 id="landing-title">Open a data file to start</h2>
                <p>
                    Drop a CSV, Parquet or JSON file anywhere, or choose one. It never leaves this
                    computer.
                </p>
                <OpenFileButton label="Choose a file" primary testId="open-file-input" />
                <OpenStatus />
            </div>
        </main>
    );
}

// The data pane before anything is connected
export function ConnectPane() {
    const session = useDataSession();
    const [connecting, setConnecting] = useState(false);
    // The dialog sits outside the pane, so the pane's button and text styles stay out of it
    return (
        <>
            <aside className="dm-data dm-connect" aria-label="Connect" data-testid="data-pane">
                <h2 className="dm-caps">Connect</h2>
                <p>To a file</p>
                <OpenFileButton label="Text, Parquet or JSON file" testId="connect-file-input" />
                {session.server ? (
                    <>
                        <p>To a server</p>
                        <button
                            type="button"
                            className="dm-btn"
                            onClick={() => setConnecting(true)}
                            data-testid="connect-postgres"
                        >
                            PostgreSQL
                        </button>
                    </>
                ) : null}
            </aside>
            {connecting ? <ConnectServerDialog onClose={() => setConnecting(false)} /> : null}
        </>
    );
}

// Shown over the editor while a file is dragged over the window
export function FileDropOverlay() {
    const openFile = useOpenFile();
    const over = useWindowFileDrop((file) => void openFile(file));
    return (
        <div className="dm-file-drop" data-over={over} aria-hidden="true">
            <div className="dm-file-drop-card">
                <Icon name="table" size={20} />
                Drop to open the file
            </div>
        </div>
    );
}
