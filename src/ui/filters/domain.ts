// The values a filter control offers: the members of a list, or the bounds of a slider.
// Members and row-level bounds are "all values in the database" (after the data source
// filters). An aggregate's bounds come from the view's own marks, so a SUM(Sales) slider
// spans the bars you can see, like Tableau's.
import { useEffect, useState } from 'react';
import {
    compile,
    dataSourcePredicates,
    fieldExpression,
    quoteId,
    type Row,
} from '../../compiler/index.ts';
import {
    findField,
    type DataSource,
    type Filter,
    type Parameter,
    type Scalar,
    type Sheet,
} from '../../spec/index.ts';
import { useDataSession } from '../canvas/session.ts';
import { useEditor } from '../context.ts';
import { today } from './model.ts';

// More members than this is a wildcard or a condition job, not a checkbox list
export const MAX_MEMBERS = 1000;

// What a control needs: the members (a checkbox list) or the bounds (a slider)
export type DomainNeed = 'members' | 'range';

export interface DomainQuery {
    kind: DomainNeed;
    sql: string;
}

function sourceSql(dataSource: DataSource): string {
    const { predicates } = dataSourcePredicates(dataSource);
    const where =
        predicates.length > 0 ? ` WHERE ${predicates.map((p) => `(${p})`).join(' AND ')}` : '';
    return `${quoteId(`dsv_${dataSource.id}`)}${where}`;
}

// The SQL behind a filter's control. Undefined when its field can't be read (a calc that
// doesn't compile yet, say): the control then shows the condition as text.
export function domainQuery(
    sheet: Sheet,
    dataSource: DataSource,
    filter: Filter,
    need: DomainNeed,
    parameters: Parameter[] = [],
): DomainQuery | undefined {
    if (!findField(dataSource, filter.field)) return undefined;
    const quiet = () => {};
    const env = { dataSource, options: {}, report: quiet };

    // An aggregate: the view without this filter, with the aggregate as an extra column
    if (need === 'range' && filter.aggregation) {
        const probe = 'filter-domain';
        const layers = sheet.layers.map((layer, index) =>
            index === 0
                ? {
                      ...layer,
                      encodings: {
                          ...layer.encodings,
                          tooltip: [
                              ...layer.encodings.tooltip,
                              {
                                  id: probe,
                                  field: filter.field,
                                  role: 'measure' as const,
                                  aggregation: filter.aggregation,
                              },
                          ],
                      },
                  }
                : layer,
        );
        const others = sheet.filters.filter((other) => other.id !== filter.id);
        // `now` only matters to relative date filters, whose range doesn't move the bounds much
        const compiled = compile({ ...sheet, layers, filters: others }, dataSource, {
            now: today(),
            parameters,
        });
        const column = compiled.ok
            ? compiled.plan.columns.find((c) => c.pills.includes(probe))
            : undefined;
        if (compiled.ok && compiled.sql && column) {
            const name = quoteId(column.name);
            return {
                kind: 'range',
                sql: `SELECT MIN(${name}) AS "min", MAX(${name}) AS "max" FROM (${compiled.sql})`,
            };
        }
        return undefined;
    }

    const expression = fieldExpression(filter.field, filter.date, env, []);
    if (!expression) return undefined;
    if (need === 'members') {
        return {
            kind: 'members',
            sql:
                `SELECT DISTINCT ${expression.sql} AS "value" FROM ${sourceSql(dataSource)} ` +
                `ORDER BY "value" ASC NULLS LAST LIMIT ${MAX_MEMBERS + 1}`,
        };
    }
    return {
        kind: 'range',
        sql: `SELECT MIN(${expression.sql}) AS "min", MAX(${expression.sql}) AS "max" FROM ${sourceSql(dataSource)}`,
    };
}

export interface Domain {
    status: 'loading' | 'ready' | 'failed' | 'none';
    members: Scalar[];
    // More members than MAX_MEMBERS: the list shows the first ones
    truncated: boolean;
    min?: number | string;
    max?: number | string;
}

// Results per data source object and SQL. A reload makes a new data source object.
const cache = new WeakMap<DataSource, Map<string, Promise<Row[]>>>();

function cachedQuery(dataSource: DataSource, sql: string, run: (sql: string) => Promise<Row[]>) {
    let results = cache.get(dataSource);
    if (!results) cache.set(dataSource, (results = new Map()));
    let rows = results.get(sql);
    if (!rows) {
        rows = run(sql);
        results.set(sql, rows);
        // A failed query may work next time (the engine was still starting)
        rows.catch(() => results.delete(sql));
    }
    return rows;
}

function toDomain(query: DomainQuery, rows: Row[]): Domain {
    if (query.kind === 'members') {
        const members = rows.map((row) => row.value ?? null);
        return {
            status: 'ready',
            members: members.slice(0, MAX_MEMBERS),
            truncated: members.length > MAX_MEMBERS,
        };
    }
    const bound = (value: Scalar | undefined) =>
        typeof value === 'number' || typeof value === 'string' ? value : undefined;
    return {
        status: 'ready',
        members: [],
        truncated: false,
        min: bound(rows[0]?.min),
        max: bound(rows[0]?.max),
    };
}

const none: Domain = { status: 'none', members: [], truncated: false };

// The domain a control shows. `need` undefined: this control doesn't need one.
export function useFilterDomain(
    sheet: Sheet,
    dataSource: DataSource,
    filter: Filter,
    need: DomainNeed | undefined,
): Domain {
    const session = useDataSession();
    const parameters = useEditor((state) => state.workbook.parameters);
    const query = need ? domainQuery(sheet, dataSource, filter, need, parameters) : undefined;
    const sql = query?.sql;
    const kind = query?.kind;
    const [domain, setDomain] = useState<{ sql?: string; domain: Domain }>({ domain: none });

    useEffect(() => {
        if (!sql || !kind) return;
        let current = true;
        cachedQuery(dataSource, sql, (text) => session.query(text))
            .then((rows) => {
                if (current) setDomain({ sql, domain: toDomain({ kind, sql }, rows) });
            })
            .catch((error: unknown) => {
                console.error('Filter values query failed:', error);
                if (current) setDomain({ sql, domain: { ...none, status: 'failed' } });
            });
        return () => {
            current = false;
        };
    }, [sql, kind, dataSource, session]);

    if (!sql) return none;
    // The answer for an older query is no answer for this one
    if (domain.sql !== sql) return { ...none, status: 'loading' };
    return domain.domain;
}
