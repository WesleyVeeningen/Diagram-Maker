// "Connect to Postgres" (#32): two steps in one dialog. First the server (its address and
// the token it printed) and the database login, then a schema, a table and live or
// extract. The password goes to the server once and is never kept here; the token and
// address live in the data session's memory only, never in the workbook.
import { useState, type ReactNode } from 'react';
import type { ServerMode, ServerTable, SslMode } from '../../data/index.ts';
import { useDataSession } from '../canvas/session.ts';
import { openDataSourceCommand } from '../commands.ts';
import { useEditorStore } from '../context.ts';
import { Dialog, FormRow } from './Dialog.tsx';
import './data-pane.css';

const DEFAULT_SERVER = 'http://127.0.0.1:8787';

const SSL_LABELS: Record<SslMode, string> = {
    'verify-full': 'Verify certificate (verify-full)',
    require: 'Encrypt, don’t verify (require)',
    prefer: 'Encrypt if possible (prefer)',
    disable: 'No encryption (disable)',
};

function isLocalHost(host: string): boolean {
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host.trim().toLowerCase());
}

function Select({
    id,
    label,
    value,
    onChange,
    children,
    testId,
}: {
    id: string;
    label?: string;
    value: string;
    onChange(value: string): void;
    children: ReactNode;
    testId?: string;
}) {
    return (
        <div className="dm-select">
            <select
                id={id}
                aria-label={label}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                data-testid={testId}
            >
                {children}
            </select>
        </div>
    );
}

export function ConnectServerDialog({ onClose }: { onClose(): void }) {
    const session = useDataSession();
    const store = useEditorStore();
    const server = session.server;

    // Step 1: server and login
    const [url, setUrl] = useState(DEFAULT_SERVER);
    const [token, setToken] = useState('');
    const [host, setHost] = useState('localhost');
    const [port, setPort] = useState('5432');
    const [database, setDatabase] = useState('');
    const [user, setUser] = useState('');
    const [password, setPassword] = useState('');
    // Until the person picks one: verify certificates, except on this machine
    const [sslChoice, setSslChoice] = useState<SslMode>();
    const sslMode = sslChoice ?? (isLocalHost(host) ? 'prefer' : 'verify-full');

    // Step 2: what to open
    const [schemas, setSchemas] = useState<string[]>();
    const [schema, setSchema] = useState('');
    const [tables, setTables] = useState<ServerTable[]>([]);
    const [table, setTable] = useState('');
    const [mode, setMode] = useState<ServerMode>('extract');
    const [sampleText, setSampleText] = useState('');

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();

    async function loadTables(name: string) {
        setSchema(name);
        setTables([]);
        setTable('');
        if (!server || !name) return;
        try {
            const found = await server.tables(name);
            setTables(found);
            setTable(found[0]?.name ?? '');
        } catch (failed) {
            setError(failed instanceof Error ? failed.message : String(failed));
        }
    }

    const portNumber = Number(port);
    const sample = sampleText.trim() === '' ? undefined : Number(sampleText);

    let problem: string | undefined;
    if (!server) problem = 'This editor can’t connect to databases';
    else if (busy) problem = schemas ? 'Opening…' : 'Connecting…';
    else if (!schemas) {
        if (!url.trim()) problem = 'Enter the server address';
        else if (!token.trim()) problem = 'Enter the token the server printed';
        else if (!host.trim()) problem = 'Enter the database host';
        else if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
            problem = 'The port must be a number from 1 to 65535';
        } else if (!database.trim()) problem = 'Enter the database name';
        else if (!user.trim()) problem = 'Enter the user name';
    } else if (!table) problem = 'Pick a table';
    else if (
        mode === 'extract' &&
        sample !== undefined &&
        !(Number.isInteger(sample) && sample > 0)
    ) {
        problem = 'The row limit must be a whole number above 0';
    }

    async function connect() {
        if (!server) return;
        setBusy(true);
        setError(undefined);
        try {
            const result = await server.connect(
                { url, token: token.trim() },
                {
                    host: host.trim(),
                    port: portNumber,
                    database: database.trim(),
                    user: user.trim(),
                    password: password || undefined,
                    sslMode,
                },
            );
            // Done with it: the server keeps the connection, this form forgets the password
            setPassword('');
            setSchemas(result.schemas);
            const first = result.schemas.includes('public') ? 'public' : result.schemas[0];
            if (first) await loadTables(first);
        } catch (failed) {
            setError(failed instanceof Error ? failed.message : String(failed));
        } finally {
            setBusy(false);
        }
    }

    async function open() {
        if (!server) return;
        setBusy(true);
        setError(undefined);
        const dataSource = await server.open({
            schema,
            table,
            mode,
            limit: mode === 'extract' ? sample : undefined,
        });
        setBusy(false);
        if (!dataSource) {
            setError(session.state.getState().error ?? `Could not open ${table}`);
            return;
        }
        store.getState().dispatch(openDataSourceCommand(dataSource, table));
        onClose();
    }

    return (
        <Dialog
            title={schemas ? 'Pick a table' : 'Connect to Postgres'}
            submitLabel={schemas ? 'Open' : 'Connect'}
            problem={problem}
            error={error}
            onSubmit={() => void (schemas ? open() : connect())}
            onClose={onClose}
            testId="connect-postgres-dialog"
        >
            {!schemas ? (
                <>
                    <FormRow
                        label="Server"
                        htmlFor="server-url"
                        hint="Start it with pnpm server. It prints its address and a token."
                    >
                        <input
                            id="server-url"
                            className="dm-input"
                            value={url}
                            onChange={(event) => setUrl(event.target.value)}
                            data-testid="server-url"
                            spellCheck={false}
                        />
                    </FormRow>
                    <FormRow label="Token" htmlFor="server-token">
                        <input
                            id="server-token"
                            className="dm-input"
                            type="password"
                            autoComplete="off"
                            value={token}
                            onChange={(event) => setToken(event.target.value)}
                            data-testid="server-token"
                        />
                    </FormRow>
                    <FormRow label="Host" htmlFor="pg-host">
                        <input
                            id="pg-host"
                            className="dm-input"
                            value={host}
                            onChange={(event) => setHost(event.target.value)}
                            data-testid="pg-host"
                            spellCheck={false}
                        />
                    </FormRow>
                    <FormRow label="Port" htmlFor="pg-port">
                        <input
                            id="pg-port"
                            className="dm-input is-number"
                            inputMode="numeric"
                            value={port}
                            onChange={(event) => setPort(event.target.value)}
                            data-testid="pg-port"
                        />
                    </FormRow>
                    <FormRow label="Database" htmlFor="pg-database">
                        <input
                            id="pg-database"
                            className="dm-input"
                            value={database}
                            onChange={(event) => setDatabase(event.target.value)}
                            data-testid="pg-database"
                            spellCheck={false}
                        />
                    </FormRow>
                    <FormRow label="User" htmlFor="pg-user">
                        <input
                            id="pg-user"
                            className="dm-input"
                            autoComplete="username"
                            value={user}
                            onChange={(event) => setUser(event.target.value)}
                            data-testid="pg-user"
                            spellCheck={false}
                        />
                    </FormRow>
                    <FormRow
                        label="Password"
                        htmlFor="pg-password"
                        hint="Sent to the server only, never saved. Leave it empty for the login the server has pinned."
                    >
                        <input
                            id="pg-password"
                            className="dm-input"
                            type="password"
                            autoComplete="off"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            data-testid="pg-password"
                        />
                    </FormRow>
                    <FormRow label="SSL" htmlFor="pg-ssl">
                        <Select
                            id="pg-ssl"
                            value={sslMode}
                            onChange={(value) => setSslChoice(value as SslMode)}
                            testId="pg-ssl"
                        >
                            {(Object.keys(SSL_LABELS) as SslMode[]).map((key) => (
                                <option key={key} value={key}>
                                    {SSL_LABELS[key]}
                                </option>
                            ))}
                        </Select>
                    </FormRow>
                </>
            ) : (
                <>
                    <FormRow label="Schema" htmlFor="pg-schema">
                        <Select
                            id="pg-schema"
                            value={schema}
                            onChange={(value) => void loadTables(value)}
                            testId="pg-schema"
                        >
                            {schemas.map((name) => (
                                <option key={name} value={name}>
                                    {name}
                                </option>
                            ))}
                        </Select>
                    </FormRow>
                    <FormRow label="Table" htmlFor="pg-table">
                        <Select id="pg-table" value={table} onChange={setTable} testId="pg-table">
                            {tables.map((item) => (
                                <option key={item.name} value={item.name}>
                                    {item.kind === 'view' ? `${item.name} (view)` : item.name}
                                </option>
                            ))}
                        </Select>
                    </FormRow>
                    <FormRow
                        label="Mode"
                        hint={
                            mode === 'extract'
                                ? 'Copies the table into this tab once. Every feature works, offline too. Refresh it from the data pane.'
                                : 'Every view asks the database. Views live mode can’t translate yet run on an extract, and say so.'
                        }
                    >
                        <div className="dm-segmented" role="radiogroup" aria-label="Mode">
                            {(['extract', 'live'] as const).map((key) => (
                                <button
                                    key={key}
                                    type="button"
                                    role="radio"
                                    aria-checked={mode === key}
                                    onClick={() => setMode(key)}
                                    data-testid={`mode-${key}`}
                                >
                                    {key === 'extract' ? 'Extract' : 'Live'}
                                </button>
                            ))}
                        </div>
                    </FormRow>
                    {mode === 'extract' ? (
                        <FormRow label="Rows" htmlFor="pg-sample" hint="Empty for the whole table">
                            <input
                                id="pg-sample"
                                className="dm-input is-number"
                                inputMode="numeric"
                                placeholder="All"
                                value={sampleText}
                                onChange={(event) => setSampleText(event.target.value)}
                                data-testid="pg-sample"
                            />
                        </FormRow>
                    ) : null}
                </>
            )}
        </Dialog>
    );
}
