// Quoting for Postgres. Names from the client are only ever used after they were found in
// the catalog, and then always quoted, never pasted in raw.

// Postgres cuts identifiers at 63 bytes, so two longer names could end up the same
export const MAX_IDENTIFIER_BYTES = 63;

export function quoteIdent(name: string): string {
    if (name.includes('\0')) throw new Error('A name can not contain a NUL character');
    return `"${name.replaceAll('"', '""')}"`;
}

export function fitsIdentifier(name: string): boolean {
    const bytes = Buffer.byteLength(name, 'utf8');
    return bytes > 0 && bytes <= MAX_IDENTIFIER_BYTES && !name.includes('\0');
}
