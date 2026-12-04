// Step 8: grand totals, subtotals and the "Total" of an analytics reference line
// (architecture.md §7.5, #29). Automatic totals re-aggregate the underlying rows of the
// marks that survived the measure filters, never the marks themselves, so AVG and COUNTD
// totals come out right. One extra query does every total the view needs:
//
//   <the marks query's CTEs>,
//   dm_survivors   AS (SELECT DISTINCT <view dims> FROM marks),
//   dm_totals_base AS (SELECT *, <dim expressions> FROM <relation before marks>),
//   dm_totals      AS (SELECT <dims>, <aggregates>, <GROUPING() bits> AS "$grouping"
//                      FROM dm_totals_base WHERE EXISTS (<row of a surviving mark>)
//                      GROUP BY GROUPING SETS (...))
//   SELECT * FROM dm_totals
//
// Each grouping set keeps some of the view's dimensions and totals over the rest.
// src/render/analytics/totals.ts places the rows in the pane grid; "$grouping" says which
// set a row belongs to (GROUPING() bits, first dimension highest, 1 = totalled over).
import { MEASURE_NAMES_COLUMN, type PostStep, type QueryColumn } from './types.ts';
import type { StageContext } from './extensions.ts';
import { quoteId } from './sql.ts';
import { relationBefore, renderSql } from './stages.ts';

export const GROUPING_COLUMN = '$grouping';

export type TotalsStep = Extract<PostStep, { kind: 'totals' }>;

// The GROUPING() value of a row that keeps exactly `keep` of `dims`
export function groupingMask(dims: readonly string[], keep: readonly string[]): number {
    let mask = 0;
    dims.forEach((dim, index) => {
        if (!keep.includes(dim)) mask += 2 ** (dims.length - 1 - index);
    });
    return mask;
}

export function planTotals(context: StageContext): TotalsStep | undefined {
    const { sheet, report, layout, columns, stages } = context;
    const { totals } = sheet;
    const dims = columns.filter((c) => c.role === 'dimension').map((c) => c.name);
    const pageCols = layout.pages.map((level) => level.column);

    // Header levels that can be totalled over. Measure Names isn't a query column, so a
    // total can only keep it, never drop it.
    function levels(shelf: 'rows' | 'columns', grand: boolean, label: string): number[] {
        const headers = layout[shelf].headers;
        if (headers.length === 0) return [];
        const wanted = new Set<number>();
        if (grand) wanted.add(0);
        headers.forEach((level, index) => {
            const pill = sheet[shelf].find((p) => p.id === level.pill);
            // A subtotal on the innermost level would repeat every mark
            if (pill?.subtotals && index < headers.length - 1) wanted.add(index + 1);
        });
        const names = headers.findIndex((level) => level.column === MEASURE_NAMES_COLUMN);
        const kept = [...wanted].filter((level) => names === -1 || level > names);
        if (kept.length < wanted.size) {
            report('warning', ['totals'], `${label} can't total over Measure Names`);
        }
        // Headers that are measures (a discrete measure) can't be grouped by
        const grouped = headers.every(
            (level) => level.column === MEASURE_NAMES_COLUMN || dims.includes(level.column),
        );
        if (!grouped && kept.length > 0) {
            report('warning', ['totals'], `${label} need dimensions as headers`);
            return [];
        }
        return kept.sort((a, b) => a - b);
    }

    // Column grand totals add a row: totals over the row headers. Row grand totals add a
    // column: totals over the column headers.
    const rowLevels = levels('rows', totals.columnGrandTotals, 'Column grand totals');
    const colLevels = levels('columns', totals.rowGrandTotals, 'Row grand totals');
    const rowCols = layout.rows.headers.map((l) => l.column).filter((c) => dims.includes(c));
    const colCols = layout.columns.headers.map((l) => l.column).filter((c) => dims.includes(c));
    const rowDepth = layout.rows.headers.length;
    const colDepth = layout.columns.headers.length;
    const keepAbove = (headers: typeof layout.rows.headers, level: number) =>
        headers.slice(0, level).map((l) => l.column);

    const sets: string[][] = [];
    const analyticsSets: string[][] = [];
    const addSet = (drop: string[], to = sets) => {
        const keep = dims.filter((dim) => !drop.includes(dim));
        if (!to.some((set) => set.join('|') === keep.join('|'))) to.push(keep);
    };
    const rowOptions = [...rowLevels, rowDepth];
    const colOptions = [...colLevels, colDepth];
    for (const r of rowOptions) {
        for (const c of colOptions) {
            if (r === rowDepth && c === colDepth) continue;
            const keptRows = keepAbove(layout.rows.headers, r);
            const keptCols = keepAbove(layout.columns.headers, c);
            addSet([
                ...rowCols.filter((col) => !keptRows.includes(col)),
                ...colCols.filter((col) => !keptCols.includes(col)),
            ]);
        }
    }

    // Reference lines, bands and distributions whose value is the Total of a measure
    const axisDims = [...layout.rows.axes, ...layout.columns.axes]
        .flatMap((slot) => slot.pills.map((p) => p.column))
        .filter((column) => dims.includes(column));
    const headerCols = [...rowCols, ...colCols];
    const wantsTotal = (value: { source: string; computation?: string }) =>
        value.source === 'measure' && value.computation === 'total';
    for (const item of sheet.analytics) {
        const values =
            item.kind === 'referenceLine'
                ? [item.value]
                : item.kind === 'referenceBand'
                  ? [item.from, item.to]
                  : item.kind === 'distributionBand' && item.distribution.type === 'percentages'
                    ? [item.distribution.of]
                    : [];
        if (!values.some(wantsTotal) || !('scope' in item)) continue;
        const keep =
            item.scope === 'table'
                ? pageCols
                : item.scope === 'pane'
                  ? [...pageCols, ...headerCols]
                  : [...pageCols, ...headerCols, ...axisDims];
        addSet(
            dims.filter((dim) => !keep.includes(dim)),
            analyticsSets,
        );
    }
    if (sets.length === 0 && analyticsSets.length === 0) return undefined;

    // Two-pass totals (Total using Sum, Average, ...) aggregate the marks in JS, so only
    // the analytics totals need the query then
    const sqlSets = totals.using === 'automatic' ? [...sets] : [];
    for (const keep of analyticsSets) {
        if (!sqlSets.some((set) => set.join('|') === keep.join('|'))) sqlSets.push(keep);
    }

    if (!sheet.options.aggregateMeasures) {
        report('warning', ['totals'], 'Totals need aggregated measures');
        return undefined;
    }

    return {
        kind: 'totals',
        sql: sqlSets.length > 0 ? totalsSql(stages, columns, dims, sqlSets) : null,
        dims,
        rowLevels,
        colLevels,
    };
}

function totalsSql(
    stages: StageContext['stages'],
    columns: QueryColumn[],
    dims: string[],
    sets: string[][],
): string {
    const dimColumns = columns.filter((c) => c.role === 'dimension');
    // Measures the marks stage aggregates itself (not a later join)
    const measures = columns.filter(
        (c) =>
            c.role === 'measure' &&
            c.aggregation !== undefined &&
            stages.marks.select.includes(`${c.sql} AS ${quoteId(c.name)}`),
    );
    const base = `$t_`;
    const alias = (name: string) => quoteId(base + name);

    const survivors = {
        name: 'dm_survivors',
        sql:
            dims.length > 0
                ? `SELECT DISTINCT ${dims.map(quoteId).join(', ')} FROM marks`
                : 'SELECT 1 FROM marks LIMIT 1',
    };
    const baseSelect = ['*', ...dimColumns.map((c) => `${c.sql} AS ${alias(c.name)}`)];
    const totalsBase = {
        name: 'dm_totals_base',
        sql: `SELECT ${baseSelect.join(', ')}\nFROM ${relationBefore(stages, 'marks')}`,
    };

    // GROUPING() only takes columns some set groups by. A dimension no set keeps is
    // totalled over in every row: its bit is always 1.
    const grouped = dims.filter((dim) => sets.some((keep) => keep.includes(dim)));
    const bits = dims.map((dim, index) => {
        const weight = 2 ** (dims.length - 1 - index);
        return grouped.includes(dim) ? `GROUPING(${alias(dim)}) * ${weight}` : String(weight);
    });
    const select = [
        ...dims.map((dim) => `${grouped.includes(dim) ? alias(dim) : 'NULL'} AS ${quoteId(dim)}`),
        ...measures.map((c) => `${c.sql} AS ${quoteId(c.name)}`),
        `${bits.length > 0 ? bits.join(' + ') : '0'} AS ${quoteId(GROUPING_COLUMN)}`,
    ];
    const matches =
        dims.length > 0
            ? dims
                  .map((dim) => `s.${quoteId(dim)} IS NOT DISTINCT FROM b.${alias(dim)}`)
                  .join(' AND ')
            : 'TRUE';
    let totalsSelect =
        `SELECT ${select.join(', ')}\nFROM dm_totals_base AS b\n` +
        `WHERE EXISTS (SELECT 1 FROM dm_survivors AS s WHERE ${matches})`;
    // Only the grand total (no dimension kept): one plain aggregate, no GROUP BY
    if (grouped.length > 0) {
        const groupingSets = sets.map((keep) => `(${keep.map(alias).join(', ')})`).join(', ');
        totalsSelect += `\nGROUP BY GROUPING SETS (${groupingSets})`;
    }

    const copy = {
        ...stages,
        final: {
            ctes: [survivors, totalsBase, { name: 'dm_totals', sql: totalsSelect }],
            columns: [],
            joins: [],
        },
        orderBy: [],
    };
    const sql = renderSql(copy);
    const tail = '\nSELECT * FROM marks';
    if (!sql.endsWith(tail)) throw new Error('Unexpected marks query shape');
    return `${sql.slice(0, -tail.length)}\nSELECT * FROM dm_totals`;
}
