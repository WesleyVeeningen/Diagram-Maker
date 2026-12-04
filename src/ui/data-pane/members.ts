// What the dialogs need to know about a field's data: its members (group and set dialogs)
// and its range (bins dialog). Asked through the compiler with a throwaway sheet, so groups,
// bins and calcs read the same way they do in a view.
import { useEffect, useState } from 'react';
import { compile, type Row } from '../../compiler/index.ts';
import {
    emptySheet,
    type DataSource,
    type Id,
    type Parameter,
    type Pill,
    type Scalar,
    type Sheet,
} from '../../spec/index.ts';
import { useDataSession } from '../canvas/session.ts';

const MAX_MEMBERS = 1000;

function scratchSheet(dataSource: DataSource, rows: Pill[]): Sheet {
    return { ...emptySheet('$members', 'Members', dataSource.id), rows };
}

// The SQL for every member of a field, in header order (nulls last)
export function membersSql(
    dataSource: DataSource,
    fieldId: Id,
    parameters: Parameter[],
): string | undefined {
    const sheet = scratchSheet(dataSource, [{ id: 'p1', field: fieldId, role: 'dimension' }]);
    const result = compile(sheet, dataSource, { parameters });
    return result.ok && result.sql ? `${result.sql}\nLIMIT ${MAX_MEMBERS + 1}` : undefined;
}

// MIN, MAX and COUNT of a numeric field, for the suggested bin size
export function rangeSql(dataSource: DataSource, fieldId: Id): string | undefined {
    const measure = (id: string, aggregation: 'min' | 'max' | 'count'): Pill => ({
        id,
        field: fieldId,
        role: 'measure',
        aggregation,
    });
    const sheet = scratchSheet(dataSource, [
        measure('p1', 'min'),
        measure('p2', 'max'),
        measure('p3', 'count'),
    ]);
    const result = compile(sheet, dataSource);
    return result.ok && result.sql ? result.sql : undefined;
}

export type Loaded<T> =
    { status: 'loading' } | { status: 'ready'; value: T } | { status: 'failed'; error: string };

function useQuery<T>(sql: string | undefined, read: (rows: Row[]) => T): Loaded<T> {
    const session = useDataSession();
    const [state, setState] = useState<{ sql?: string; loaded: Loaded<T> }>({
        loaded: { status: 'loading' },
    });

    useEffect(() => {
        if (!sql) return;
        const controller = new AbortController();
        session
            .query(sql, controller.signal)
            .then((rows) => setState({ sql, loaded: { status: 'ready', value: read(rows) } }))
            .catch((error: unknown) => {
                if (controller.signal.aborted) return;
                const message = error instanceof Error ? error.message : String(error);
                setState({ sql, loaded: { status: 'failed', error: message } });
            });
        return () => controller.abort();
        // `read` is a plain mapping; the SQL decides what is asked
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session, sql]);

    if (!sql) return { status: 'failed', error: 'This field can’t be read' };
    return state.sql === sql ? state.loaded : { status: 'loading' };
}

export interface Members {
    values: Scalar[];
    // More than MAX_MEMBERS: the list is cut
    truncated: boolean;
}

export function useMembers(
    dataSource: DataSource,
    fieldId: Id,
    parameters: Parameter[] = [],
): Loaded<Members> {
    return useQuery(membersSql(dataSource, fieldId, parameters), (rows) => ({
        values: rows.slice(0, MAX_MEMBERS).map((row) => row.d0 ?? null),
        truncated: rows.length > MAX_MEMBERS,
    }));
}

export interface FieldRange {
    min: number | null;
    max: number | null;
    count: number;
}

export function useRange(dataSource: DataSource, fieldId: Id): Loaded<FieldRange> {
    return useQuery(rangeSql(dataSource, fieldId), (rows) => {
        const row = rows[0] ?? {};
        const number = (value: Scalar | undefined) => (typeof value === 'number' ? value : null);
        return { min: number(row.m0), max: number(row.m1), count: number(row.m2) ?? 0 };
    });
}

// How a member reads in a list: Null, numbers and booleans as text
export function memberText(value: Scalar): string {
    if (value === null) return 'Null';
    return String(value);
}
