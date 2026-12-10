// What the exporter writes, and how. Every output goes through one `Files` map, so
// `pnpm golden` can write it and `pnpm golden:check` can compare it with the disk.
import { toCanonical } from './canonical.ts';

export type Content = string | Uint8Array;

export class Files {
    readonly map = new Map<string, Content>();

    // Path relative to fixtures/, like "golden/calc/arithmetic.json"
    text(path: string, content: string) {
        this.add(path, content);
    }

    // A value as canonical JSON text: sorted keys, two spaces, trailing newline
    json(path: string, value: unknown) {
        this.add(path, toCanonical(value));
    }

    bytes(path: string, content: Uint8Array) {
        this.add(path, content);
    }

    private add(path: string, content: Content) {
        if (this.map.has(path)) throw new Error(`Two goldens write ${path}`);
        this.map.set(path, content);
    }
}

// The folders the exporter owns, one per row of architecture.md §5.3. Everything under them
// is generated except `fixtures/compat/mac`, which the Mac app writes.
export const GENERATED_FOLDERS = [
    'spec/valid',
    'spec/canonical',
    'spec/invalid',
    'spec/diagnostics',
    'spec/migrations',
    'spec/helpers',
    'golden/calc',
    'golden/compile',
    'golden/assemble',
    'golden/scene',
    'golden/format',
    'golden/numeric',
    'golden/model',
    'compat/web',
];
