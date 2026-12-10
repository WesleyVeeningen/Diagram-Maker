// The text every golden is written as. The same rule as saveWorkbook (src/workbook/save.ts):
// keys sorted at every level, two-space indent, a trailing newline. Goldens hold plain JSON
// values only: no undefined, no NaN, no Infinity, so the output never depends on the machine.

function sortKeys(value: unknown, path: string): unknown {
    if (Array.isArray(value)) return value.map((item, i) => sortKeys(item, `${path}[${i}]`));
    if (value === undefined) throw new Error(`undefined at ${path}`);
    if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new Error(`${value} at ${path}: goldens hold finite numbers only`);
    }
    if (typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol') {
        throw new Error(`${typeof value} at ${path}`);
    }
    if (value instanceof Map || value instanceof Set) {
        throw new Error(`${value.constructor.name} at ${path}: convert it to plain JSON first`);
    }
    if (typeof value !== 'object' || value === null) return value;

    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
        const item = (value as Record<string, unknown>)[key];
        // A key holding undefined is "not there", the way JSON.stringify treats it
        if (item === undefined) continue;
        sorted[key] = sortKeys(item, `${path}.${key}`);
    }
    return sorted;
}

export function toCanonical(value: unknown): string {
    return JSON.stringify(sortKeys(value, '$'), null, 2) + '\n';
}

// Drops what JSON can't hold the way JSON.stringify does (undefined keys), turns Maps into
// plain objects and non-finite numbers into null, so engine output can be recorded as it is
export function plain<T>(value: T): unknown {
    return JSON.parse(
        JSON.stringify(value, (_key, item) => {
            if (item instanceof Map) return Object.fromEntries(item as Map<string, unknown>);
            if (item instanceof Set) return [...(item as Set<unknown>)];
            return item;
        }),
    );
}
