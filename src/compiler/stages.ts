// The fixed chain of CTE stages the marks query is built from (architecture.md §6):
//
//   source → dsf → ctx → step 4 CTEs → rows → dimf → step 6 CTEs → marks
//
// Each stage has one owner. #13 fills `marks` only. The others are extension points:
// later issues fill in their own stage and never reorder the chain. Stages with nothing
// in them are left out of the SQL, so simple sheets get simple SQL.
import { quoteId } from './sql.ts';

// A named CTE, like `lod_fixed_1 AS (...)`. Its SQL reads from relationBefore() of the
// stage it belongs to.
export interface Cte {
    name: string;
    sql: string;
}

export interface QueryStages {
    // The data source view (step 1, extract filters, already ran when it was loaded)
    source: string;
    // Step 2: data source filters, WHERE over the source (#21)
    dataSourceFilters: string[];
    // Step 3: context filters, WHERE over dsf (#21)
    contextFilters: string[];
    // Step 4: FIXED LODs (#24), computed sets (#25) and Top N (#21), each a CTE over ctx
    fixed: Cte[];
    // Row-level calcs (#22) and joined FIXED results (#24), added to every row
    rowColumns: string[];
    rowJoins: string[];
    // Step 5: dimension filters, WHERE over rows (#21)
    dimensionFilters: string[];
    // Step 6: INCLUDE / EXCLUDE LODs (#24), CTEs over dimf joined into marks
    viewLod: Cte[];
    viewLodColumns: string[];
    viewLodJoins: string[];
    // Step 7: aggregate to the view's level of detail (#13), measure filters (#21)
    marks: {
        select: string[];
        // False when measures are disaggregated: one mark per row
        groupBy: boolean;
        having: string[];
    };
    // Step 8: CTEs over the marks, LEFT JOINed into the final SELECT. TOTAL() of a table
    // calc (#23) re-aggregates the rows of the surviving marks per partition here.
    final: { ctes: Cte[]; columns: string[]; joins: string[] };
    orderBy: string[];
}

export type StageName = 'dsf' | 'ctx' | 'fixed' | 'rows' | 'dimf' | 'viewLod' | 'marks';

export function emptyStages(source: string): QueryStages {
    return {
        source,
        dataSourceFilters: [],
        contextFilters: [],
        fixed: [],
        rowColumns: [],
        rowJoins: [],
        dimensionFilters: [],
        viewLod: [],
        viewLodColumns: [],
        viewLodJoins: [],
        marks: { select: [], groupBy: true, having: [] },
        final: { ctes: [], columns: [], joins: [] },
        orderBy: [],
    };
}

function hasRowStage(stages: QueryStages) {
    return stages.rowColumns.length > 0 || stages.rowJoins.length > 0;
}

function hasViewLod(stages: QueryStages) {
    return stages.viewLodColumns.length > 0 || stages.viewLodJoins.length > 0;
}

// The relation a stage reads from: the closest stage before it that isn't empty.
// Step 4 CTEs read from ctx, step 6 CTEs from dimf (or whatever stands in for them).
export function relationBefore(stages: QueryStages, stage: StageName): string {
    const chain: { name: StageName; present: boolean }[] = [
        { name: 'dsf', present: stages.dataSourceFilters.length > 0 },
        { name: 'ctx', present: stages.contextFilters.length > 0 },
        { name: 'fixed', present: false },
        { name: 'rows', present: hasRowStage(stages) },
        { name: 'dimf', present: stages.dimensionFilters.length > 0 },
        { name: 'viewLod', present: false },
        { name: 'marks', present: true },
    ];

    let relation = quoteId(stages.source);
    for (const link of chain) {
        if (link.name === stage) return relation;
        if (link.present) relation = link.name;
    }
    return relation;
}

function where(predicates: string[]) {
    return predicates.map((predicate) => `(${predicate})`).join(' AND ');
}

// Indent every line of a CTE body
function indent(sql: string) {
    return sql
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n');
}

// The full query: a WITH chain of the stages that are in use, then the marks
export function renderSql(stages: QueryStages): string {
    const ctes: Cte[] = [];

    if (stages.dataSourceFilters.length > 0) {
        ctes.push({
            name: 'dsf',
            sql: `SELECT * FROM ${relationBefore(stages, 'dsf')}\nWHERE ${where(stages.dataSourceFilters)}`,
        });
    }
    if (stages.contextFilters.length > 0) {
        ctes.push({
            name: 'ctx',
            sql: `SELECT * FROM ${relationBefore(stages, 'ctx')}\nWHERE ${where(stages.contextFilters)}`,
        });
    }
    ctes.push(...stages.fixed);
    if (hasRowStage(stages)) {
        const input = relationBefore(stages, 'rows');
        const columns = [`${input}.*`, ...stages.rowColumns].join(', ');
        const joins = stages.rowJoins.map((join) => `\n${join}`).join('');
        ctes.push({ name: 'rows', sql: `SELECT ${columns}\nFROM ${input}${joins}` });
    }
    if (stages.dimensionFilters.length > 0) {
        ctes.push({
            name: 'dimf',
            sql: `SELECT * FROM ${relationBefore(stages, 'dimf')}\nWHERE ${where(stages.dimensionFilters)}`,
        });
    }
    ctes.push(...stages.viewLod);

    // Step 7. With a view-level LOD joined in, the measure filters must see the joined
    // values, so they move from HAVING to a WHERE after the join (architecture.md §6).
    const marks = stages.marks;
    const viewLod = hasViewLod(stages);
    let marksSql = `SELECT ${marks.select.join(', ')}\nFROM ${relationBefore(stages, 'marks')}`;
    if (marks.groupBy && marks.select.length > 0) marksSql += '\nGROUP BY ALL';
    if (marks.having.length > 0 && !viewLod) marksSql += `\nHAVING ${where(marks.having)}`;

    if (viewLod) {
        ctes.push({ name: 'marks_base', sql: marksSql });
        const columns = ['marks_base.*', ...stages.viewLodColumns].join(', ');
        const joins = stages.viewLodJoins.map((join) => `\n${join}`).join('');
        let joined = `SELECT ${columns}\nFROM marks_base${joins}`;
        if (marks.having.length > 0) joined += `\nWHERE ${where(marks.having)}`;
        ctes.push({ name: 'marks', sql: joined });
    } else {
        ctes.push({ name: 'marks', sql: marksSql });
    }

    ctes.push(...stages.final.ctes);

    const withClause = ctes.map((cte) => `${cte.name} AS (\n${indent(cte.sql)}\n)`).join(',\n');
    const final = stages.final;
    const select =
        final.columns.length > 0 || final.joins.length > 0
            ? `SELECT ${['marks.*', ...final.columns].join(', ')}\nFROM marks${final.joins.map((join) => `\n${join}`).join('')}`
            : 'SELECT * FROM marks';
    let sql = `WITH\n${withClause}\n${select}`;
    if (stages.orderBy.length > 0) sql += `\nORDER BY ${stages.orderBy.join(', ')}`;
    return sql;
}
