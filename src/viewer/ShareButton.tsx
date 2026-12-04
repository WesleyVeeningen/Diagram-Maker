// Share, in the editor's top bar: export the packaged workbook (.dmwx) and build the viewer
// link for wherever it gets hosted. A workbook on the built-in sample data gets a #spec=
// link straight away, since the viewer already has its data.
import './viewer.css';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { download } from '../export/download.ts';
import { useDataSession } from '../ui/canvas/session.ts';
import { useEditor, useEditorStore } from '../ui/context.ts';
import { Icon } from '../ui/shell/Icon.tsx';
import { packWorkbook } from '../workbook/index.ts';
import { resolveWorkbookUrl, specLink, workbookLink } from './link.ts';
import { packageName, withEmbeddedData } from './model.ts';
import { isSampleWorkbook } from './sample.ts';
import { ShareContext } from './shareContext.ts';

async function copyText(text: string, fallback: HTMLInputElement | null): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        // No clipboard permission: select the text so the person can copy it themselves
        fallback?.select();
        return false;
    }
}

type Note = { tone: 'good' | 'error' | 'quiet'; text: string } | undefined;

function NoteLine({ note, testId }: { note: Note; testId?: string }) {
    return (
        <p className="dm-share-note" data-tone={note?.tone} role="status" data-testid={testId}>
            {note?.text}
        </p>
    );
}

function LinkRow({
    label,
    link,
    testId,
    onCopied,
}: {
    label: string;
    link: string;
    testId: string;
    onCopied(ok: boolean): void;
}) {
    const inputRef = useRef<HTMLInputElement>(null);
    return (
        <div className="dm-share-row">
            <input
                ref={inputRef}
                className="dm-viewer-input"
                readOnly
                value={link}
                aria-label={label}
                data-testid={testId}
                onFocus={(event) => event.target.select()}
            />
            <button
                type="button"
                className="dm-btn"
                onClick={async () => onCopied(await copyText(link, inputRef.current))}
            >
                Copy link
            </button>
        </div>
    );
}

function ShareDialog({ onClose }: { onClose(): void }) {
    const store = useEditorStore();
    const session = useDataSession();
    const share = useContext(ShareContext);
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const urlId = useId();
    const [sample, setSample] = useState<string | null>();
    const [sampleNote, setSampleNote] = useState<Note>();
    const [packNote, setPackNote] = useState<Note>();
    const [packing, setPacking] = useState(false);
    const [hosted, setHosted] = useState('');
    const [linkNote, setLinkNote] = useState<Note>();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (dialog && !dialog.open) dialog.showModal();
    }, []);

    // Sample data? Then the whole workbook fits in the link: make it and copy it
    useEffect(() => {
        let live = true;
        const workbook = store.getState().workbook;
        void isSampleWorkbook(workbook, (sql) => session.query(sql)).then(async (yes) => {
            if (!live) return;
            const link = yes ? specLink(window.location.href, workbook) : null;
            setSample(link);
            if (link && (await copyText(link, null))) {
                if (live) setSampleNote({ tone: 'good', text: 'Link copied' });
            }
        });
        return () => {
            live = false;
        };
    }, [store, session]);

    async function exportPackage() {
        if (!share) return;
        setPacking(true);
        setPackNote({ tone: 'quiet', text: 'Packing the workbook and its data…' });
        try {
            const workbook = store.getState().workbook;
            const bytes = await packWorkbook(withEmbeddedData(workbook), share.exportData);
            download(
                new Blob([bytes as BlobPart], { type: 'application/zip' }),
                packageName(workbook),
            );
            const kb = Math.max(1, Math.round(bytes.byteLength / 1024));
            setPackNote({ tone: 'good', text: `Saved ${packageName(workbook)} (${kb} KB)` });
        } catch (error) {
            console.error('Could not export the packaged workbook:', error);
            setPackNote({ tone: 'error', text: 'The workbook could not be packed. Try again.' });
        } finally {
            setPacking(false);
        }
    }

    const resolved = hosted.trim() ? resolveWorkbookUrl(hosted, window.location.href) : null;
    const viewerLink = resolved ? workbookLink(window.location.href, resolved) : null;

    return (
        <dialog
            ref={dialogRef}
            className="dm-share-dialog"
            aria-labelledby={titleId}
            data-testid="share-dialog"
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
        >
            <div className="dm-share-head">
                <h2 id={titleId}>Share a view-only link</h2>
                <button
                    type="button"
                    className="dm-btn is-icon"
                    aria-label="Close"
                    onClick={onClose}
                >
                    <Icon name="close" />
                </button>
            </div>
            <div className="dm-share-body">
                {sample ? (
                    <section className="dm-share-step dm-share-sample" data-testid="share-sample">
                        <p>
                            This workbook uses the sample data, so the link carries the whole
                            workbook. Anyone with it sees your dashboards, read-only.
                        </p>
                        <LinkRow
                            label="Sample data link"
                            link={sample}
                            testId="share-spec-link"
                            onCopied={(ok) =>
                                setSampleNote(
                                    ok
                                        ? { tone: 'good', text: 'Link copied' }
                                        : { tone: 'quiet', text: 'Press ⌘C or Ctrl+C to copy' },
                                )
                            }
                        />
                        {sampleNote ? <NoteLine note={sampleNote} /> : null}
                    </section>
                ) : null}

                <section className="dm-share-step">
                    <h3>
                        <span className="dm-share-num">1</span>Download the packaged workbook
                    </h3>
                    <p>A .dmwx file holds the workbook and a copy of its data.</p>
                    <div className="dm-share-row">
                        <button
                            type="button"
                            className="dm-btn is-primary"
                            onClick={exportPackage}
                            disabled={!share || packing}
                            data-testid="share-download"
                        >
                            Download .dmwx
                        </button>
                    </div>
                    <NoteLine
                        note={share ? packNote : { tone: 'quiet', text: 'No data engine here' }}
                        testId="share-download-note"
                    />
                </section>

                <section className="dm-share-step">
                    <h3>
                        <span className="dm-share-num">2</span>Put it on a web host
                    </h3>
                    <p>
                        Any static host works: the site this app runs on, or one that lets other
                        sites read its files (it sends <code>Access-Control-Allow-Origin</code>).
                        Anyone with the link can download the file and its data.
                    </p>
                </section>

                <section className="dm-share-step">
                    <h3>
                        <span className="dm-share-num">3</span>
                        <label htmlFor={urlId}>Paste its address to get the link</label>
                    </h3>
                    <input
                        id={urlId}
                        className="dm-viewer-input"
                        type="url"
                        inputMode="url"
                        placeholder="https://example.com/files/sales.dmwx"
                        value={hosted}
                        onChange={(event) => {
                            setHosted(event.target.value);
                            setLinkNote(undefined);
                        }}
                        aria-invalid={hosted.trim() !== '' && !resolved}
                        data-testid="share-url"
                    />
                    {viewerLink ? (
                        <LinkRow
                            label="Viewer link"
                            link={viewerLink}
                            testId="share-viewer-link"
                            onCopied={(ok) =>
                                setLinkNote(
                                    ok
                                        ? { tone: 'good', text: 'Link copied' }
                                        : { tone: 'quiet', text: 'Press ⌘C or Ctrl+C to copy' },
                                )
                            }
                        />
                    ) : null}
                    <NoteLine
                        note={
                            hosted.trim() !== '' && !resolved
                                ? { tone: 'error', text: 'Use an http or https address' }
                                : linkNote
                        }
                    />
                </section>
            </div>
        </dialog>
    );
}

export function ShareButton() {
    const hasWork = useEditor((s) => s.workbook.sheets.length > 0);
    const [open, setOpen] = useState(false);
    return (
        <>
            <button
                type="button"
                className="dm-btn"
                onClick={() => setOpen(true)}
                disabled={!hasWork}
                title="Share a view-only link"
                data-testid="share"
            >
                Share
            </button>
            {open ? <ShareDialog onClose={() => setOpen(false)} /> : null}
        </>
    );
}
