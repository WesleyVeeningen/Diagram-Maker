// The app: the editor on a DuckDB-WASM data session. DuckDB only starts when the landing
// asks for it, so the first paint never waits on it.
import { useState } from 'react';
import { createEngine } from './data/index.ts';
import { createDataSession } from './ui/canvas/index.ts';
import { EditorShell } from './ui/index.ts';

export default function App() {
    const [session] = useState(() => createDataSession(() => createEngine()));
    return <EditorShell session={session} />;
}
