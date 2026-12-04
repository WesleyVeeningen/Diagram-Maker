// Live mode: the compiler's DuckDB SQL -> Postgres, for a documented subset only.
//
// This is not a SQL parser. It tokenizes the query, checks every token against allow-lists,
// and rewrites the few DuckDB-only constructs the compiler emits for plain views (GROUP BY
// ALL, year(), float division). Anything outside the subset is answered with 'unsupported',
// and the app runs that view on an extract instead. Anything that could never be a view
// query (a write, a second statement) is answered with 'refused', and the app shows the error.
//
// Security comes first. A query passes only when:
// - it is one SELECT (or WITH ... SELECT): no ';', no comments, no dollar quotes, no '::'
// - every bare word is a keyword, an allowed function, a cast type, or a name the query
//   itself declares (a CTE or an alias), and none of them is a Postgres keyword like TABLE,
//   VALUES or CURRENT_USER that means something of its own
// - every FROM and JOIN reads a CTE of the query, the data source or a subquery, never
//   another table
// - a qualified name is relation.column, with a CTE or FROM alias of the query in front;
//   the server checks no column name is a function (`t.f` calls f(t) when t has no f)
// - no comma joins, no quoted function names, no typed literals but DATE and TIMESTAMP
// The server then runs it inside BEGIN READ ONLY with a statement_timeout, as a cursor
// (which only accepts a SELECT), so even a gap here can't write.

export type Translation =
    | {
          ok: true;
          sql: string;
          startsWithWith: boolean;
          // Names read as `relation.name`. Postgres reads `t.f` as the function f(t) when t
          // has no column f, so the server checks none of these is a function (catalog.ts).
          fields: string[];
      }
    | { ok: false; code: 'refused' | 'unsupported'; reason: string };

type TokenKind = 'word' | 'quoted' | 'string' | 'number' | 'punct';

interface Token {
    kind: TokenKind;
    // As written in the query (strings and quoted names with their quotes)
    text: string;
    // Lowercased for words, the unescaped name for quoted identifiers
    value: string;
    // Paren depth the token sits at; '(' and ')' carry the outer depth
    depth: number;
    // Added by a rewrite, not written by the client. The checks that run again after the
    // rewrites skip synthetic words: EXTRACT(YEAR FROM x) reads no table.
    synthetic?: boolean;
}

class Stop extends Error {
    readonly code: 'refused' | 'unsupported';
    constructor(code: 'refused' | 'unsupported', reason: string) {
        super(reason);
        this.code = code;
    }
}

const refuse = (reason: string) => new Stop('refused', reason);
const unsupported = (reason: string) => new Stop('unsupported', reason);

export const MAX_SQL_LENGTH = 100_000;
// Deeper nesting than any compiled view, and deep enough to stop the recursive rewrites
const MAX_DEPTH = 64;

// Words that write, change state or control transactions. Seeing one is a refusal, not
// an unsupported feature, so the app never quietly falls back for them.
const WRITE_WORDS = new Set([
    'insert',
    'update',
    'delete',
    'merge',
    'upsert',
    'drop',
    'create',
    'alter',
    'truncate',
    'grant',
    'revoke',
    'copy',
    'set',
    'reset',
    'call',
    'do',
    'vacuum',
    'analyze',
    'analyse',
    'lock',
    'comment',
    'refresh',
    'listen',
    'notify',
    'unlisten',
    'prepare',
    'execute',
    'deallocate',
    'declare',
    'fetch',
    'move',
    'begin',
    'commit',
    'rollback',
    'savepoint',
    'release',
    'into',
    'returning',
    'load',
    'import',
    'discard',
    'checkpoint',
    'cluster',
    'reindex',
    'attach',
    'detach',
    'install',
    'pragma',
    'export',
]);

// Keywords the subset uses
const KEYWORDS = new Set([
    'select',
    'from',
    'where',
    'group',
    'by',
    'having',
    'order',
    'asc',
    'desc',
    'nulls',
    'first',
    'last',
    'with',
    'as',
    'and',
    'or',
    'not',
    'in',
    'is',
    'null',
    'true',
    'false',
    'case',
    'when',
    'then',
    'else',
    'end',
    'distinct',
    'between',
    'limit',
    'offset',
    'all',
    'join',
    'left',
    'inner',
    'on',
    'using',
    'exists',
]);

// Words Postgres gives a meaning of its own. They may never be used as a name, so a query
// can't declare `AS table` and then use `TABLE secret` to read past the FROM check.
const RESERVED = new Set([
    'table',
    'values',
    'union',
    'except',
    'intersect',
    'lateral',
    'only',
    'tablesample',
    'for',
    'window',
    'over',
    'filter',
    'within',
    'collate',
    'array',
    'row',
    'interval',
    'recursive',
    'materialized',
    'natural',
    'full',
    'right',
    'outer',
    'cross',
    'similar',
    'escape',
    'like',
    'ilike',
    'any',
    'some',
    'user',
    'current_user',
    'session_user',
    'current_role',
    'current_catalog',
    'current_schema',
    'current_date',
    'current_time',
    'current_timestamp',
    'localtime',
    'localtimestamp',
    'default',
    'placing',
    'references',
    'check',
    'constraint',
    'primary',
    'foreign',
    'unique',
    'both',
    'leading',
    'trailing',
    'symmetric',
    'asymmetric',
    'variadic',
    'verbose',
    'freeze',
    'authorization',
    'binary',
    'concurrently',
    'notnull',
    'isnull',
    'overlaps',
    'qualify',
    'pivot',
    'unpivot',
    'sample',
    'exclude',
    'replace',
    'struct',
    'list',
    'map',
    'semi',
    'anti',
    'asof',
    'positional',
    'ordinality',
    'grouping',
    'sets',
    'cube',
    'rollup',
    'fetch',
    'nothing',
    'show',
    'describe',
    'summarize',
    'explain',
]);

// Every Postgres keyword that is reserved, or can't be a column name, or can be a function
// or type name (catcode R, C and T in pg_get_keywords(), Postgres 18). A bare one is never a
// plain name: CURRENT_USER is a function, ROW(...) builds a value, a type name before a
// string is a typed literal. Outside KEYWORDS, a bare one is unsupported, even when the
// query declared it with AS.
const PG_KEYWORDS = new Set(
    (
        'all analyse analyze and any array as asc asymmetric authorization between bigint ' +
        'binary bit boolean both case cast char character check coalesce collate collation ' +
        'column concurrently constraint create cross current_catalog current_date ' +
        'current_role current_schema current_time current_timestamp current_user dec ' +
        'decimal default deferrable desc distinct do else end except exists extract false ' +
        'fetch float for foreign freeze from full grant greatest group grouping having ilike ' +
        'in initially inner inout int integer intersect interval into is isnull join json ' +
        'json_array json_arrayagg json_exists json_object json_objectagg json_query ' +
        'json_scalar json_serialize json_table json_value lateral leading least left like ' +
        'limit localtime localtimestamp merge_action national natural nchar none normalize ' +
        'not notnull null nullif numeric offset on only or order out outer overlaps overlay ' +
        'placing position precision primary real references returning right row select ' +
        'session_user setof similar smallint some substring symmetric system_user table ' +
        'tablesample then time timestamp to trailing treat trim true union unique user using ' +
        'values varchar variadic verbose when where window with xmlattributes xmlconcat ' +
        'xmlelement xmlexists xmlforest xmlnamespaces xmlparse xmlpi xmlroot xmlserialize ' +
        'xmltable'
    ).split(' '),
);

// Keywords that may sit right before a '(' without being a function call. All of them are
// reserved or column-name keywords in Postgres, which can never name a function. (BY is
// unreserved, so it only counts right after GROUP or ORDER; see checkWords.)
const PAREN_KEYWORDS = new Set([
    'select',
    'from',
    'where',
    'having',
    'as',
    'and',
    'or',
    'not',
    'in',
    'case',
    'when',
    'then',
    'else',
    'distinct',
    'between',
    'limit',
    'offset',
    'all',
    'join',
    'on',
    'using',
    'exists',
    'by',
]);

// Keywords that Postgres also takes as a type or function name, so `is 'x'` or `first 'x'`
// would be a typed literal: never right before a string
const TYPE_LIKE_KEYWORDS = new Set(['is', 'left', 'inner', 'join', 'first', 'last', 'nulls', 'by']);

// Type names that may start a typed literal: DATE '2024-01-31', TIMESTAMP '2024-01-31 10:00'.
// The compiler writes dates this way, and both databases read these two the same way.
const LITERAL_TYPES = new Set(['date', 'timestamp']);

// Aggregates: the same name and meaning in DuckDB and Postgres
const AGGREGATES = new Set([
    'sum',
    'avg',
    'min',
    'max',
    'count',
    'stddev_samp',
    'stddev_pop',
    'var_samp',
    'var_pop',
]);

// Scalar functions with the same name and meaning in both
const SCALARS = new Set([
    'coalesce',
    'nullif',
    'abs',
    'floor',
    'ceil',
    'ceiling',
    'round',
    'sqrt',
    'power',
    'ln',
    'exp',
    'upper',
    'lower',
    'length',
    'greatest',
    'least',
    'date_trunc',
    'cast',
]);

// DuckDB date part functions -> the EXTRACT field. DuckDB gives BIGINT, so we cast to it.
const DATE_PARTS: Record<string, string> = {
    year: 'YEAR',
    quarter: 'QUARTER',
    month: 'MONTH',
    day: 'DAY',
    hour: 'HOUR',
    minute: 'MINUTE',
    dayofweek: 'DOW',
    isodow: 'ISODOW',
    dayofyear: 'DOY',
};

// date_trunc() levels both sides know, with the same meaning (weeks start on Monday)
const TRUNC_LEVELS = new Set(['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute']);

// CAST(... AS <type>): DuckDB name -> Postgres name
const CAST_TYPES: Record<string, string> = {
    date: 'DATE',
    bigint: 'BIGINT',
    integer: 'INTEGER',
    int: 'INTEGER',
    double: 'DOUBLE PRECISION',
    float: 'DOUBLE PRECISION',
    varchar: 'TEXT',
    text: 'TEXT',
    boolean: 'BOOLEAN',
    timestamp: 'TIMESTAMP',
};

const TWO_CHAR_PUNCT = new Set(['<=', '>=', '<>', '!=']);
const ONE_CHAR_PUNCT = new Set(['(', ')', ',', '.', '*', '+', '-', '/', '%', '=', '<', '>']);

function tokenize(sql: string): Token[] {
    const tokens: Token[] = [];
    let depth = 0;
    let i = 0;
    const push = (kind: TokenKind, text: string, value: string) =>
        tokens.push({ kind, text, value, depth });

    while (i < sql.length) {
        const ch = sql[i]!;
        const next = sql[i + 1];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (ch === ';') throw refuse('Only one statement is allowed: remove the ";"');
        if ((ch === '-' && next === '-') || (ch === '/' && next === '*')) {
            throw refuse('Comments are not allowed in a live query');
        }
        if (ch === "'") {
            let j = i + 1;
            let value = '';
            for (;;) {
                if (j >= sql.length) throw refuse('A text value is missing its closing quote');
                if (sql[j] === "'") {
                    if (sql[j + 1] === "'") {
                        value += "'";
                        j += 2;
                        continue;
                    }
                    break;
                }
                value += sql[j];
                j++;
            }
            const prev = tokens.at(-1);
            // E'..', U&'..', B'..', X'..': prefixed strings change how the text is read
            if (prev && prev.kind === 'word' && /[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
                throw unsupported(
                    `Text values with a prefix (${prev.text}'...') are not supported`,
                );
            }
            push('string', sql.slice(i, j + 1), value);
            i = j + 1;
            continue;
        }
        if (ch === '"') {
            let j = i + 1;
            let value = '';
            for (;;) {
                if (j >= sql.length) throw refuse('A name is missing its closing quote');
                if (sql[j] === '"') {
                    if (sql[j + 1] === '"') {
                        value += '"';
                        j += 2;
                        continue;
                    }
                    break;
                }
                value += sql[j];
                j++;
            }
            if (value === '' || value.includes('\0')) throw refuse('A quoted name is empty');
            push('quoted', sql.slice(i, j + 1), value);
            i = j + 1;
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i))![0];
            const after = sql[i + match.length];
            if (after !== undefined && after.charCodeAt(0) > 0x7f) {
                throw unsupported('Names outside quotes must be plain ASCII');
            }
            push('word', match, match.toLowerCase());
            i += match.length;
            continue;
        }
        if (/[0-9]/.test(ch) || (ch === '.' && next !== undefined && /[0-9]/.test(next))) {
            const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(sql.slice(i))![0];
            const after = sql[i + match.length];
            if (after !== undefined && /[A-Za-z0-9_.]/.test(after)) {
                throw unsupported(`The number "${match}${after}..." is not supported`);
            }
            push('number', match, match);
            i += match.length;
            continue;
        }
        const two = sql.slice(i, i + 2);
        if (TWO_CHAR_PUNCT.has(two)) {
            push('punct', two, two);
            i += 2;
            continue;
        }
        if (two === '::') throw unsupported('The "::" cast is not supported; use CAST()');
        if (two === '//') throw unsupported('Integer division ("//") is not supported');
        // Each || can double a value; a few in a row build one bigger than Node can read
        if (two === '||') throw unsupported('Joining text ("||") is not supported in live mode');
        if (ONE_CHAR_PUNCT.has(ch)) {
            if (ch === '(') {
                push('punct', ch, ch);
                depth++;
                if (depth > MAX_DEPTH) throw unsupported('The query is nested too deeply');
            } else if (ch === ')') {
                depth--;
                if (depth < 0) throw refuse('A ")" has no matching "("');
                push('punct', ch, ch);
            } else {
                push('punct', ch, ch);
            }
            i++;
            continue;
        }
        if (ch === '$') throw refuse('Parameters and dollar quotes are not allowed');
        if (ch.charCodeAt(0) > 0x7f) throw unsupported('Names outside quotes must be plain ASCII');
        throw unsupported(`"${ch}" is not supported in live mode`);
    }
    if (depth !== 0) throw refuse('A "(" has no matching ")"');
    return tokens;
}

const isWord = (token: Token | undefined, ...values: string[]) =>
    token?.kind === 'word' && values.includes(token.value);
const isPunct = (token: Token | undefined, value: string) =>
    token?.kind === 'punct' && token.value === value;

// Index of the ')' that closes the '(' at `open`
function closeOf(tokens: Token[], open: number): number {
    const depth = tokens[open]!.depth;
    for (let i = open + 1; i < tokens.length; i++) {
        if (isPunct(tokens[i], ')') && tokens[i]!.depth === depth) return i;
    }
    throw refuse('A "(" has no matching ")"');
}

// `x IS [NOT] DISTINCT FROM y` is a comparison, not a FROM clause
function isDistinctFrom(tokens: Token[], i: number): boolean {
    if (!isWord(tokens[i - 1], 'distinct')) return false;
    return (
        isWord(tokens[i - 2], 'is') || (isWord(tokens[i - 2], 'not') && isWord(tokens[i - 3], 'is'))
    );
}

// Names the query declares: CTEs (`name AS (`) and aliases (`AS name`)
interface Names {
    // CTE name -> index of the ')' that ends its body. Postgres only lets a query read a
    // CTE after that point: inside its own body, or before it, the same name is a real
    // table. The data source view is declared by the server ahead of everything (-1).
    ctes: Map<string, number>;
    // Every `AS name` (columns and relations)
    aliases: Set<string>;
    // `FROM x AS name`, `JOIN (SELECT ...) AS name`: the only aliases that may qualify a name
    relations: Set<string>;
}

// Bare names fold to lower case in Postgres (value is lowercased), quoted ones stay as written
function nameOf(token: Token): string {
    return token.value;
}

// The FROM or JOIN keyword at `i` (not IS DISTINCT FROM, not a rewrite's EXTRACT(.. FROM ..))
function isRelationKeyword(tokens: Token[], i: number): boolean {
    if (tokens[i]?.synthetic) return false;
    return isWord(tokens[i], 'from', 'join') && !isDistinctFrom(tokens, i);
}

// Does the AS at `i` name a relation: `FROM x AS name`, `FROM (SELECT ...) AS name`?
function namesRelation(tokens: Token[], i: number): boolean {
    const before = tokens[i - 1];
    if (!before) return false;
    if (before.kind === 'word' || before.kind === 'quoted') return isRelationKeyword(tokens, i - 2);
    if (!isPunct(before, ')')) return false;
    for (let j = i - 2; j >= 0; j--) {
        if (isPunct(tokens[j], '(') && tokens[j]!.depth === before.depth) {
            return isRelationKeyword(tokens, j - 1);
        }
    }
    return false;
}

function declaredNames(tokens: Token[], view: string): Names {
    const ctes = new Map<string, number>([[view, -1]]);
    const aliases = new Set<string>();
    const relations = new Set<string>();
    tokens.forEach((token, i) => {
        // WITH only at the very start: a CTE inside a subquery has a scope of its own
        if (isWord(token, 'with') && i !== 0) {
            throw unsupported('WITH inside a subquery is not supported');
        }
        const named = token.kind === 'word' || token.kind === 'quoted';
        if (named && isWord(tokens[i + 1], 'as') && isPunct(tokens[i + 2], '(')) {
            // CTE: only after WITH or after the ')' + ',' of the CTE before it, at the top
            const before = tokens[i - 1];
            const listed =
                isWord(before, 'with') || (isPunct(before, ',') && isPunct(tokens[i - 2], ')'));
            if (listed && token.depth === 0) {
                if (ctes.has(nameOf(token))) throw refuse(`"${token.value}" is declared twice`);
                ctes.set(nameOf(token), closeOf(tokens, i + 2));
            }
        }
        if (isWord(token, 'as')) {
            const next = tokens[i + 1];
            if (
                next &&
                (next.kind === 'word' || next.kind === 'quoted') &&
                !isPunct(tokens[i + 2], '(')
            ) {
                // CAST(x AS type) declares nothing
                if (!(next.kind === 'word' && next.value in CAST_TYPES)) {
                    aliases.add(nameOf(next));
                    if (namesRelation(tokens, i)) relations.add(nameOf(next));
                }
            }
        }
    });
    return { ctes, aliases, relations };
}

// The token right after a '.': a column of that relation, whatever its spelling, so
// `b.limit` is a column named limit, not the LIMIT keyword
const isField = (tokens: Token[], i: number) => isPunct(tokens[i - 1], '.');

function checkWords(tokens: Token[], names: Names) {
    tokens.forEach((token, i) => {
        if (token.synthetic) return;
        const next = tokens[i + 1];
        // INTERVAL '1 day', "regclass" 'x', a.regclass 'x': a (qualified) type name before a
        // string is a typed literal, which runs that type's input function. Only DATE and
        // TIMESTAMP, unqualified.
        if ((token.kind === 'word' || token.kind === 'quoted') && next?.kind === 'string') {
            const bare = token.kind === 'word' && !isField(tokens, i);
            const keyword =
                bare && KEYWORDS.has(token.value) && !TYPE_LIKE_KEYWORDS.has(token.value);
            const literal = bare && LITERAL_TYPES.has(token.value);
            if (!keyword && !literal) {
                throw unsupported(`"${token.text} '...'" is not supported in live mode`);
            }
        }
        if (token.kind !== 'word') return;
        const word = token.value;
        if (WRITE_WORDS.has(word))
            throw refuse(`Only reading is allowed: "${token.text}" is refused`);
        if (isField(tokens, i)) return; // a column name, checked in checkStructure
        const keywordBefore = isWord(tokens[i - 1], 'group', 'order') && !isField(tokens, i - 1);
        if (isWord(token, 'by') && !keywordBefore) {
            throw unsupported('BY only follows GROUP or ORDER in live mode');
        }
        if (isPunct(next, '(')) {
            if (AGGREGATES.has(word) || SCALARS.has(word) || word in DATE_PARTS) return;
            if (PAREN_KEYWORDS.has(word)) return; // IN (...), AS (...), FROM (...), EXISTS (...)
            throw unsupported(`The function ${token.text}() is not supported in live mode`);
        }
        if (KEYWORDS.has(word)) return;
        if (word in CAST_TYPES && isWord(tokens[i - 1], 'as')) return;
        if (LITERAL_TYPES.has(word) && next?.kind === 'string') return;
        if (RESERVED.has(word) || PG_KEYWORDS.has(word)) {
            throw unsupported(`"${token.text}" is not supported in live mode`);
        }
        if (names.ctes.has(word) || names.aliases.has(word)) return;
        throw unsupported(`"${token.text}" is not supported in live mode`);
    });
}

// What may follow a relation in FROM or JOIN: its alias, the next join, or the next clause
function checkAfterRelation(tokens: Token[], i: number, keyword: Token) {
    const next = tokens[i];
    if (!next || isPunct(next, ')') || isPunct(next, ',')) return;
    if (isWord(next, 'as')) {
        const alias = tokens[i + 1];
        if (alias?.kind === 'word' || alias?.kind === 'quoted') {
            return checkAfterRelation(tokens, i + 2, keyword);
        }
    }
    if (
        isWord(
            next,
            'join',
            'left',
            'inner',
            'on',
            'using',
            'where',
            'group',
            'having',
            'order',
            'limit',
            'offset',
        )
    ) {
        return;
    }
    throw unsupported(`"${next.text}" after ${keyword.text.toUpperCase()} is not supported`);
}

function checkStructure(tokens: Token[], names: Names): string[] {
    const first = tokens[0];
    if (!isWord(first, 'select', 'with')) {
        // A write word anywhere would have been refused already; this is e.g. "TABLE x"
        throw refuse('Only a SELECT query is allowed');
    }
    // Depths at which we are inside a FROM clause (where a ',' would be a comma join)
    const inFrom = new Set<number>();
    const fields = new Set<string>();

    tokens.forEach((token, i) => {
        if (token.kind === 'quoted' && isPunct(tokens[i + 1], '(')) {
            throw unsupported('Calling a function by a quoted name is not supported');
        }
        // The name after a '.' was checked with the '.': it is never a keyword
        if (isField(tokens, i)) return;
        // A rewrite's words (EXTRACT, OFFSET 0, ...) never end a FROM clause
        if (token.synthetic && token.kind === 'word') return;
        if (isPunct(token, '.')) {
            const left = tokens[i - 1];
            const right = tokens[i + 1];
            const leftOk = left && (left.kind === 'word' || left.kind === 'quoted');
            const rightOk =
                right && (right.kind === 'word' || right.kind === 'quoted' || isPunct(right, '*'));
            if (
                !leftOk ||
                !rightOk ||
                isField(tokens, i - 1) ||
                isPunct(tokens[i + 2], '(') ||
                isPunct(tokens[i + 2], '.')
            ) {
                throw unsupported('Only relation.column names are supported');
            }
            // The qualifier must be a CTE or a FROM/JOIN alias of this query, never a schema
            if (!names.ctes.has(nameOf(left)) && !names.relations.has(nameOf(left))) {
                throw unsupported(`"${left.text}" is not a table of this query`);
            }
            if (!isPunct(right, '*')) fields.add(nameOf(right));
            return;
        }
        if (isRelationKeyword(tokens, i)) {
            if (isWord(token, 'from')) inFrom.add(token.depth);
            const target = tokens[i + 1];
            if (isPunct(target, '(')) {
                // Only a subquery, whose own FROM is checked too. `FROM (a JOIN b)` would
                // join outside every check here.
                if (!isWord(tokens[i + 2], 'select')) {
                    throw unsupported(`Only a subquery may follow ${token.text.toUpperCase()} (`);
                }
                checkAfterRelation(tokens, closeOf(tokens, i + 1) + 1, token);
                return;
            }
            if (!target || (target.kind !== 'word' && target.kind !== 'quoted')) {
                throw unsupported(`Expected a table after ${token.text.toUpperCase()}`);
            }
            // Only a CTE whose body has ended: anything else is a real table to Postgres
            const end = names.ctes.get(nameOf(target));
            if (end === undefined || end > i) {
                throw refuse(`A live query may only read its data source, not "${target.value}"`);
            }
            if (isPunct(tokens[i + 2], '.') || isPunct(tokens[i + 2], '(')) {
                throw refuse(`A live query may only read its data source, not "${target.value}"`);
            }
            checkAfterRelation(tokens, i + 2, token);
            return;
        }
        // ON stays inside the FROM clause: a ',' after a join condition is a comma join too
        if (isWord(token, 'where', 'group', 'having', 'order', 'limit', 'offset')) {
            inFrom.delete(token.depth);
            return;
        }
        if (isPunct(token, ')')) {
            // Leaving a subquery ends any FROM clause inside it
            inFrom.delete(token.depth + 1);
            return;
        }
        if (isPunct(token, ',') && inFrom.has(token.depth)) {
            throw unsupported('Comma joins are not supported; the compiler uses JOIN');
        }
    });
    return [...fields];
}

// ---------------------------------------------------------------------------------------
// Rewrites. Each one works on the token list and returns a new one.
// ---------------------------------------------------------------------------------------

const synthetic = (kind: TokenKind, text: string, depth: number): Token => ({
    kind,
    text,
    value: kind === 'word' ? text.toLowerCase() : text,
    depth,
    synthetic: true,
});

// The select list of the SELECT that owns the token at `at` (same depth, before it)
function selectListBefore(tokens: Token[], at: number): Token[][] {
    const depth = tokens[at]!.depth;
    let start = -1;
    for (let i = at - 1; i >= 0; i--) {
        if (tokens[i]!.depth < depth) break;
        if (tokens[i]!.depth === depth && isWord(tokens[i], 'select')) {
            start = i + 1;
            break;
        }
    }
    if (start === -1) throw unsupported('GROUP BY ALL without a SELECT');
    if (isWord(tokens[start], 'distinct')) start++;
    const items: Token[][] = [[]];
    for (let i = start; i < at; i++) {
        const token = tokens[i]!;
        if (token.depth === depth && isWord(token, 'from', 'where', 'group')) break;
        if (token.depth === depth && isPunct(token, ',')) items.push([]);
        else items.at(-1)!.push(token);
    }
    return items;
}

function isAggregateItem(item: Token[]): boolean {
    return item.some(
        (token, i) =>
            token.kind === 'word' && AGGREGATES.has(token.value) && isPunct(item[i + 1], '('),
    );
}

// DuckDB's GROUP BY ALL groups by every select item that has no aggregate in it.
// Postgres doesn't have it, so list those items by position, or GROUP BY () (one group)
// when every item is an aggregate. The clause must end right after ALL: otherwise whatever
// follows would land somewhere the checks never saw it (`GROUP BY ALL, "secret"` would
// become a comma join).
function rewriteGroupByAll(tokens: Token[]): Token[] {
    const out: Token[] = [];
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i]!;
        if (
            isWord(token, 'group') &&
            !isField(tokens, i) &&
            isWord(tokens[i + 1], 'by') &&
            isWord(tokens[i + 2], 'all')
        ) {
            const after = tokens[i + 3];
            const ends =
                after === undefined ||
                (isPunct(after, ')') && after.depth === token.depth - 1) ||
                (after.depth === token.depth &&
                    isWord(after, 'having', 'order', 'limit', 'offset'));
            if (!ends) throw unsupported('GROUP BY ALL must end its GROUP BY clause');
            const items = selectListBefore(tokens, i);
            if (items.some((item) => item.some((t) => isWord(t, 'select')))) {
                throw unsupported('GROUP BY ALL over a subquery in the select list');
            }
            if (items.some((item) => item.length === 1 && isPunct(item[0], '*'))) {
                throw unsupported('GROUP BY ALL with SELECT *');
            }
            const positions = items.flatMap((item, n) => (isAggregateItem(item) ? [] : [n + 1]));
            out.push(token, tokens[i + 1]!);
            positions.forEach((position, n) => {
                if (n > 0) out.push(synthetic('punct', ',', token.depth));
                out.push(synthetic('number', String(position), token.depth));
            });
            // No grouping items: the whole table is one group, as in DuckDB
            if (positions.length === 0) {
                out.push(
                    synthetic('punct', '(', token.depth),
                    synthetic('punct', ')', token.depth),
                );
            }
            i += 2;
            continue;
        }
        out.push(token);
    }
    return out;
}

// year(x) -> CAST(EXTRACT(YEAR FROM x) AS BIGINT), and the other date parts
function rewriteDateParts(tokens: Token[]): Token[] {
    const out: Token[] = [];
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i]!;
        const field = token.kind === 'word' ? DATE_PARTS[token.value] : undefined;
        if (field && isPunct(tokens[i + 1], '(')) {
            const close = closeOf(tokens, i + 1);
            const inner = rewriteDateParts(tokens.slice(i + 2, close));
            if (
                inner.length === 0 ||
                inner.some((t) => isPunct(t, ',') && t.depth === token.depth + 1)
            ) {
                throw unsupported(`${token.text}() takes one value`);
            }
            const d = token.depth;
            out.push(
                synthetic('word', 'CAST', d),
                synthetic('punct', '(', d),
                synthetic('word', 'EXTRACT', d + 1),
                synthetic('punct', '(', d + 1),
                synthetic('word', field, d + 2),
                synthetic('word', 'FROM', d + 2),
                ...inner,
                synthetic('punct', ')', d + 1),
                synthetic('word', 'AS', d + 1),
                synthetic('word', 'BIGINT', d + 1),
                synthetic('punct', ')', d),
            );
            i = close;
            continue;
        }
        out.push(token);
    }
    return out;
}

// date_trunc('<level>', x): only levels both databases read the same way
function checkDateTrunc(tokens: Token[]) {
    tokens.forEach((token, i) => {
        if (!isWord(token, 'date_trunc')) return;
        const level = tokens[i + 2];
        if (level?.kind !== 'string' || !TRUNC_LEVELS.has(level.value.toLowerCase())) {
            throw unsupported('date_trunc() with this level is not supported in live mode');
        }
        if (!isPunct(tokens[i + 3], ','))
            throw unsupported('date_trunc() takes a level and a date');
    });
}

// CAST(x AS VARCHAR) -> CAST(x AS TEXT), DOUBLE -> DOUBLE PRECISION
function rewriteCastTypes(tokens: Token[]): Token[] {
    return tokens.map((token, i) => {
        if (token.kind === 'word' && isWord(tokens[i - 1], 'as') && token.value in CAST_TYPES) {
            // Only in a CAST: the AS sits right inside a CAST( ... ) paren
            return synthetic('word', CAST_TYPES[token.value]!, token.depth);
        }
        return token;
    });
}

function checkCasts(tokens: Token[]) {
    tokens.forEach((token, i) => {
        if (!isWord(token, 'cast') || isField(tokens, i)) return;
        if (!isPunct(tokens[i + 1], '(')) throw unsupported('CAST needs a (...)');
        const close = closeOf(tokens, i + 1);
        const typeToken = tokens[close - 1];
        const asToken = tokens[close - 2];
        if (
            !isWord(asToken, 'as') ||
            typeToken?.kind !== 'word' ||
            !(typeToken.value in CAST_TYPES)
        ) {
            throw unsupported('This CAST() is not supported in live mode');
        }
    });
}

// DuckDB's '/' always divides as floating point; Postgres divides integers as integers.
// `a / b` becomes `a * CAST(1 AS DOUBLE PRECISION) / b`. '*' and '/' share a precedence
// level and group to the left, so whatever the left operand was, it is now a double, and
// the result matches DuckDB's for every operand type.
function rewriteDivision(tokens: Token[]): Token[] {
    const out: Token[] = [];
    for (const token of tokens) {
        if (isPunct(token, '/')) {
            const d = token.depth;
            out.push(
                synthetic('punct', '*', d),
                synthetic('word', 'CAST', d),
                synthetic('punct', '(', d),
                synthetic('number', '1', d + 1),
                synthetic('word', 'AS', d + 1),
                synthetic('word', 'DOUBLE PRECISION', d + 1),
                synthetic('punct', ')', d),
            );
        }
        out.push(token);
    }
    return out;
}

// A subquery in FROM or JOIN gets OFFSET 0 unless it has a LIMIT or OFFSET already, and
// every CTE of the query is MATERIALIZED. Both stop Postgres from folding one level into the
// next: folded, `SELECT p + p + p + p FROM <the level before>` grows four times per level,
// and a short query can take gigabytes to plan, past any statement_timeout.
function fence(tokens: Token[]): Token[] {
    const before = new Map<number, Token[]>();
    tokens.forEach((token, i) => {
        if (isRelationKeyword(tokens, i) && isPunct(tokens[i + 1], '(')) {
            const close = closeOf(tokens, i + 1);
            const depth = tokens[i + 1]!.depth + 1;
            const limited = tokens
                .slice(i + 2, close)
                .some((t) => t.depth === depth && isWord(t, 'limit', 'offset'));
            if (!limited) {
                before.set(close, [
                    synthetic('word', 'OFFSET', depth),
                    synthetic('number', '0', depth),
                ]);
            }
        }
        // A top-level CTE: `name AS (`, right after WITH or after the CTE before it
        const named = token.kind === 'word' || token.kind === 'quoted';
        if (named && token.depth === 0 && isWord(tokens[i + 1], 'as')) {
            const listed =
                isWord(tokens[i - 1], 'with') ||
                (isPunct(tokens[i - 1], ',') && isPunct(tokens[i - 2], ')'));
            if (listed && isPunct(tokens[i + 2], '(')) {
                before.set(i + 2, [synthetic('word', 'MATERIALIZED', 0)]);
            }
        }
    });
    return tokens.flatMap((token, i) => [...(before.get(i) ?? []), token]);
}

function render(tokens: Token[]): string {
    let sql = '';
    tokens.forEach((token, i) => {
        const prev = tokens[i - 1];
        const tight =
            !prev ||
            isPunct(token, ')') ||
            isPunct(token, ',') ||
            isPunct(token, '.') ||
            isPunct(prev, '(') ||
            isPunct(prev, '.') ||
            // f(x), but IN (...), AS (...) and AS MATERIALIZED (...) keep their space
            (isPunct(token, '(') &&
                prev.kind === 'word' &&
                !KEYWORDS.has(prev.value) &&
                prev.value !== 'materialized');
        sql += (tight ? '' : ' ') + token.text;
    });
    return sql;
}

/**
 * The compiler's DuckDB SQL -> Postgres SQL, or why not. `view` is the data source view the
 * query reads (dsv_<id>); the server supplies it as a CTE.
 */
export function translate(duckSql: string, view: string): Translation {
    try {
        if (duckSql.length > MAX_SQL_LENGTH) throw refuse('The query is too long');
        const tokens = tokenize(duckSql);
        if (tokens.length === 0) throw refuse('The query is empty');
        const names = declaredNames(tokens, view);
        // Structure first: reading another table is a refusal, even when the name is unknown
        const fields = checkStructure(tokens, names);
        checkWords(tokens, names);
        checkDateTrunc(tokens);
        checkCasts(tokens);
        let out = rewriteGroupByAll(tokens);
        out = rewriteDateParts(out);
        out = rewriteCastTypes(out);
        out = rewriteDivision(out);
        // The rewrites moved tokens around: check what will run, not only what came in
        const again = checkStructure(out, declaredNames(out, view));
        checkWords(out, declaredNames(out, view));
        out = fence(out);
        return {
            ok: true,
            sql: render(out),
            startsWithWith: isWord(tokens[0], 'with'),
            fields: [...new Set([...fields, ...again])],
        };
    } catch (error) {
        if (error instanceof Stop) return { ok: false, code: error.code, reason: error.message };
        throw error;
    }
}
