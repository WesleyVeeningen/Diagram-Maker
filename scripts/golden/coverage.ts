// Which paths of workbook.schema.json a set of workbooks uses. A "path" is a property
// (`#/$defs/Sheet/properties/rows`) or one branch of a union (`#/$defs/Connection/oneOf/1`).
// The coverage test fails, listing them, when a path is used by no file in fixtures/spec/valid.
import schema from '../../src/spec/workbook.schema.json' with { type: 'json' };

type Schema = {
    $ref?: string;
    type?: string | string[];
    const?: unknown;
    enum?: unknown[];
    properties?: Record<string, Schema>;
    required?: string[];
    additionalProperties?: boolean | Schema;
    items?: Schema;
    oneOf?: Schema[];
    anyOf?: Schema[];
    propertyNames?: Schema;
};

const defs = (schema as unknown as { $defs: Record<string, Schema> }).$defs;
const root = (schema as unknown as { $ref: string }).$ref;

function resolve(node: Schema): { node: Schema; name?: string } {
    if (!node.$ref) return { node };
    const name = node.$ref.replace('#/$defs/', '');
    return { node: defs[name], name };
}

function typeOf(value: unknown): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
    return typeof value;
}

// Does the value fit the schema? Shape only (types, constants, keys); the files were already
// checked by the real schema, this only picks the right branch of a union.
function fits(value: unknown, node: Schema): boolean {
    const { node: s } = resolve(node);
    if (s.oneOf) return s.oneOf.some((branch) => fits(value, branch));
    if (s.anyOf) return s.anyOf.some((branch) => fits(value, branch));
    if ('const' in s) return value === s.const;
    if (s.enum) return s.enum.includes(value);
    const actual = typeOf(value);
    if (s.type) {
        const types = Array.isArray(s.type) ? s.type : [s.type];
        const ok = types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
        if (!ok) return false;
    }
    if (actual === 'object' && s.properties) {
        const object = value as Record<string, unknown>;
        for (const key of s.required ?? []) if (!(key in object)) return false;
        for (const [key, item] of Object.entries(object)) {
            const property = s.properties[key];
            if (property) {
                if (!fits(item, property)) return false;
            } else if (s.additionalProperties === false) return false;
        }
    }
    if (actual === 'array' && s.items) {
        return (value as unknown[]).every((item) => fits(item, s.items as Schema));
    }
    return true;
}

// Every path the schema defines
export function schemaPaths(): string[] {
    const paths: string[] = [];
    for (const [name, def] of Object.entries(defs)) collect(def, `#/$defs/${name}`, paths);
    return paths;
}

function collect(node: Schema, at: string, paths: string[]) {
    if (node.$ref) return;
    for (const key of ['oneOf', 'anyOf'] as const) {
        node[key]?.forEach((branch, i) => {
            paths.push(`${at}/${key}/${i}`);
            collect(branch, `${at}/${key}/${i}`, paths);
        });
    }
    for (const [key, property] of Object.entries(node.properties ?? {})) {
        paths.push(`${at}/properties/${key}`);
        collect(property, `${at}/properties/${key}`, paths);
    }
    if (node.items) collect(node.items, `${at}/items`, paths);
    if (typeof node.additionalProperties === 'object') {
        collect(node.additionalProperties, `${at}/additionalProperties`, paths);
    }
}

// Mark the paths one value uses
function mark(value: unknown, node: Schema, at: string, used: Set<string>) {
    const { node: s, name } = resolve(node);
    if (name) at = `#/$defs/${name}`;
    if (s.oneOf ?? s.anyOf) {
        const key = s.oneOf ? 'oneOf' : 'anyOf';
        (s[key] as Schema[]).forEach((branch, i) => {
            if (!fits(value, branch)) return;
            used.add(`${at}/${key}/${i}`);
            mark(value, branch, `${at}/${key}/${i}`, used);
        });
        return;
    }
    if (typeOf(value) === 'object' && s.properties) {
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            const property = s.properties[key];
            if (!property) continue;
            used.add(`${at}/properties/${key}`);
            mark(item, property, `${at}/properties/${key}`, used);
        }
    } else if (typeOf(value) === 'object' && typeof s.additionalProperties === 'object') {
        for (const item of Object.values(value as Record<string, unknown>)) {
            mark(item, s.additionalProperties, `${at}/additionalProperties`, used);
        }
    }
    if (Array.isArray(value) && s.items) {
        for (const item of value) mark(item, s.items, `${at}/items`, used);
    }
}

export function usedPaths(workbooks: unknown[]): Set<string> {
    const used = new Set<string>();
    for (const workbook of workbooks) mark(workbook, { $ref: root }, root, used);
    return used;
}

export function unusedPaths(workbooks: unknown[]): string[] {
    const used = usedPaths(workbooks);
    return schemaPaths().filter((path) => !used.has(path));
}
