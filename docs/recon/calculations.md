# Recon: calculations, table calcs, LOD, parameters, sets, groups, bins

Research for DM-3 ([GitHub #4](https://github.com/WesleyVeeningen/Diagram-Maker/issues/4)). It feeds the calc engine and the worksheet spec (#10, #14).

This document describes **how Tableau behaves**, so we can copy the semantics. It says nothing about how Tableau looks. Claims I could not confirm against Tableau's own documentation or by testing are marked **[unverified]**. Treat those as hypotheses to test before building on them.

---

## 0. Shared sample data

All worked examples use these two tables. Every expected output below can be recomputed by hand from them.

### `Sales` (8 rows)

| #   | Region | Category  | Year | Sales |
| --- | ------ | --------- | ---- | ----: |
| 1   | East   | Furniture | 2023 |   100 |
| 2   | East   | Furniture | 2024 |   150 |
| 3   | East   | Tech      | 2023 |   200 |
| 4   | East   | Tech      | 2024 |   250 |
| 5   | West   | Furniture | 2023 |    80 |
| 6   | West   | Furniture | 2024 |   120 |
| 7   | West   | Tech      | 2023 |   300 |
| 8   | West   | Tech      | 2024 |   220 |

Useful totals: East = 700, West = 720, grand total = 1420.

### `Orders` (6 rows, for customer and cohort examples)

| Order | Customer | Region | Year | Sales |
| ----: | -------- | ------ | ---- | ----: |
|     1 | Ann      | East   | 2023 |   100 |
|     2 | Ann      | East   | 2024 |    50 |
|     3 | Bob      | East   | 2024 |   200 |
|     4 | Cid      | West   | 2023 |   150 |
|     5 | Cid      | West   | 2024 |   150 |
|     6 | Dee      | West   | 2024 |    70 |

---

## 1. The calculation language

### 1.1 Lexical rules

| Element                | Form                                       | Notes                                                                                                                                                                     |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field reference        | `[Sales]`, `[Order Date]`                  | Square brackets are required when the name has spaces or special characters. They are optional for simple names **[unverified]**. A `]` inside a name is escaped as `]]`. |
| Qualified reference    | `[Orders].[Sales]`, `[Parameters].[Top N]` | Data source qualification is used for blending and parameters.                                                                                                            |
| String literal         | `'abc'` or `"abc"`                         | You escape the quote by doubling it: `'it''s'`.                                                                                                                           |
| Number literal         | `42`, `3.14`, `1e3`                        | Scientific notation **[unverified]**.                                                                                                                                     |
| Boolean literal        | `TRUE`, `FALSE`                            |                                                                                                                                                                           |
| Null literal           | `NULL`                                     |                                                                                                                                                                           |
| Date literal           | `#2024-01-31#`, `#2024-01-31 13:45:00#`    | Wrapped in `#`.                                                                                                                                                           |
| Comments               | `// to end of line` and `/* block */`      | Block comments **[unverified]**: `//` is the documented form.                                                                                                             |
| Keywords and functions | `IF`, `if`, `Sum`, `SUM`                   | Case-insensitive.                                                                                                                                                         |
| Whitespace             | anywhere between tokens                    | Newlines are not significant.                                                                                                                                             |

### 1.2 Grammar sketch (EBNF)

Operator precedence, from tightest to loosest: unary minus, `^`, `* / %`, `+ -`, comparisons and `IN`, `NOT`, `AND`, `OR`. This follows Tableau's published operator table as I remember it. The exact rank of unary minus versus `^` (is `-2^2` equal to 4 or −4?) and whether `^` is right-associative are **[unverified]**.

```ebnf
calculation     = expression ;

expression      = or_expr ;
or_expr         = and_expr , { "OR" , and_expr } ;
and_expr        = not_expr , { "AND" , not_expr } ;
not_expr        = { "NOT" } , comparison ;
comparison      = additive ,
                  [ comp_op , additive
                  | [ "NOT" ] , "IN" , "(" , expr_list , ")" ] ;   (* NOT IN: [unverified] *)
comp_op         = "=" | "==" | "!=" | "<>" | "<" | "<=" | ">" | ">=" ;
additive        = multiplicative , { ( "+" | "-" ) , multiplicative } ;
multiplicative  = power , { ( "*" | "/" | "%" ) , power } ;
power           = unary , { "^" , unary } ;           (* associativity [unverified] *)
unary           = { "-" } , primary ;

primary         = literal
                | field_ref
                | function_call
                | if_expr
                | case_expr
                | lod_expr
                | "(" , expression , ")" ;

if_expr         = "IF" , expression , "THEN" , expression ,
                  { "ELSEIF" , expression , "THEN" , expression } ,
                  [ "ELSE" , expression ] , "END" ;

case_expr       = "CASE" , expression ,
                  "WHEN" , expression , "THEN" , expression ,
                  { "WHEN" , expression , "THEN" , expression } ,
                  [ "ELSE" , expression ] , "END" ;
                  (* WHEN values must be literals or constants? [unverified] *)

lod_expr        = "{" , [ lod_keyword , [ dim_list ] , ":" ] , expression , "}" ;
                  (* "{ SUM([Sales]) }" with no keyword is a table-scoped FIXED *)
lod_keyword     = "FIXED" | "INCLUDE" | "EXCLUDE" ;
dim_list        = dim_expr , { "," , dim_expr } ;
dim_expr        = expression ;   (* must be row-level; see 2.3 *)

function_call   = identifier , "(" , [ expr_list ] , ")" ;
expr_list       = expression , { "," , expression } ;

field_ref       = bracket_name , [ "." , bracket_name ] | identifier ;
bracket_name    = "[" , { char - "]" | "]]" } , "]" ;

literal         = number | string | "TRUE" | "FALSE" | "NULL" | date_literal ;
date_literal    = "#" , { char - "#" } , "#" ;
```

Notes for the parser:

- `IIF(cond, then, else [, unknown])` is a regular function call, not syntax. Its fourth argument is returned when `cond` is NULL.
- `ELSEIF` is one word. `ELSE IF` would open a nested `IF` that needs its own `END` **[unverified]**.
- `AND` and `OR` short-circuit (Tableau's help says so for `OR`).
- `=` and `==` both mean equality. There is no assignment.

### 1.3 Types

`string`, `integer`, `float` (also called "number (decimal)"), `boolean`, `date`, `datetime`, `spatial`, plus NULL. Conversion functions are `STR`, `INT`, `FLOAT`, `DATE`, `DATETIME`, `DATEPARSE`, `MAKEDATE`, `MAKEDATETIME`.

NULL semantics:

- Arithmetic or a comparison with a NULL operand returns NULL.
- `AND` and `OR` use three-valued logic. Per the docs, if either side of `AND` is NULL, the result is NULL. Whether `FALSE AND NULL` returns FALSE (true SQL semantics) is **[unverified]**.
- In `IF`, a NULL condition counts as false and falls through to `ELSE`.
- Aggregates skip NULLs. `COUNT` counts non-NULL values.
- `ZN(x)` turns NULL into 0. `IFNULL(x, y)` and `ISNULL(x)` work as their names say.
- Division by zero returns NULL instead of an error **[unverified]**.
- `integer / integer` returns a float, so `7/2 = 3.5`. `DIV(7,2) = 3` is integer division **[unverified]**.
- String comparison case-sensitivity depends on the data source collation **[unverified]**.

### 1.4 Function library (by category)

This lists the functions we should plan for. Functions marked ★ are the core set for a first engine.

**Number:** ★`ABS`, `ACOS`, `ASIN`, `ATAN`, `ATAN2`, ★`CEILING`, `COS`, `COT`, `DEGREES`, ★`DIV`, `EXP`, ★`FLOOR`, `HEXBINX`, `HEXBINY`, `LN`, `LOG(x [, base])`, ★`MAX(a,b)`, ★`MIN(a,b)`, `PI`, ★`POWER`, `RADIANS`, ★`ROUND(x [, decimals])`, `SIGN`, `SIN`, ★`SQRT`, `SQUARE`, `TAN`, ★`ZN`.

**String:** `ASCII`, `CHAR`, ★`CONTAINS`, ★`ENDSWITH`, ★`FIND(s, sub [, start])`, `FINDNTH`, ★`LEFT`, ★`LEN`, ★`LOWER`, `LTRIM`, ★`MID(s, start [, len])` (1-based), `PROPER` **[unverified]**, ★`REPLACE`, ★`RIGHT`, `RTRIM`, `SPACE`, ★`SPLIT(s, delim, n)` (negative `n` counts from the end), ★`STARTSWITH`, ★`TRIM`, ★`UPPER`, `REGEXP_EXTRACT`, `REGEXP_EXTRACT_NTH`, `REGEXP_MATCH`, `REGEXP_REPLACE`. `MAX` and `MIN` also accept strings.

**Date:** ★`DATEADD(part, n, date)`, ★`DATEDIFF(part, start, end [, week_start])`, ★`DATENAME`, `DATEPARSE(format, s)`, ★`DATEPART`, ★`DATETRUNC(part, date [, week_start])`, ★`DAY`, `ISDATE`, `MAKEDATE`, `MAKEDATETIME`, `MAKETIME`, ★`MONTH`, `NOW`, ★`QUARTER`, `TODAY`, `WEEK`, ★`YEAR`, `ISOYEAR`, `ISOQUARTER`, `ISOWEEK`, `ISOWEEKDAY`. Date parts are string literals: `'year'`, `'quarter'`, `'month'`, `'dayofyear'`, `'day'`, `'weekday'`, `'week'`, `'hour'`, `'minute'`, `'second'`, plus `'iso-*'` variants. `DATEDIFF` counts boundaries crossed, not elapsed time, so `DATEDIFF('year', #2023-12-31#, #2024-01-01#) = 1` **[unverified]**.

**Type conversion:** ★`STR`, ★`INT` (truncates toward zero **[unverified]**), ★`FLOAT`, ★`DATE`, ★`DATETIME`.

**Logical:** ★`IF/THEN/ELSEIF/ELSE/END`, ★`CASE/WHEN`, ★`IIF`, ★`IFNULL`, ★`ISNULL`, ★`ZN`, ★`AND`, ★`OR`, ★`NOT`, ★`IN`, `ISDATE`.

**Aggregate:** ★`SUM`, ★`AVG`, ★`MIN`, ★`MAX`, ★`COUNT`, ★`COUNTD`, ★`ATTR`, ★`MEDIAN`, `PERCENTILE(x, p)`, `STDEV`, `STDEVP`, `VAR`, `VARP`, `CORR`, `COVAR`, `COVARP`, `COLLECT` (spatial).
`ATTR(x)` returns the value when every row in the partition has the same value. Otherwise it returns `*` (a special "mixed" value, which is NULL for further arithmetic **[unverified]**).

**Table calculation** (section 3): ★`RUNNING_SUM`, `RUNNING_AVG`, `RUNNING_COUNT`, `RUNNING_MIN`, `RUNNING_MAX`, ★`WINDOW_SUM`, ★`WINDOW_AVG`, `WINDOW_MIN`, `WINDOW_MAX`, `WINDOW_COUNT`, `WINDOW_MEDIAN`, `WINDOW_PERCENTILE`, `WINDOW_STDEV(P)`, `WINDOW_VAR(P)`, `WINDOW_CORR`, `WINDOW_COVAR(P)`, ★`LOOKUP(expr, offset)`, `PREVIOUS_VALUE(seed)`, ★`INDEX()`, ★`FIRST()`, ★`LAST()`, ★`SIZE()`, ★`TOTAL(expr)`, ★`RANK(expr [, 'asc'|'desc'])`, `RANK_DENSE`, `RANK_MODIFIED`, `RANK_UNIQUE`, `RANK_PERCENTILE`.

Out of scope for now: spatial functions (`MAKEPOINT`, `BUFFER`, …), pass-through `RAWSQL_*`, analytics extensions `SCRIPT_*`, `MODEL_*` predictive functions, and user functions (`USERNAME`, `ISMEMBEROF`, …).

---

## 2. Row-level vs aggregate calculations

### 2.1 Every expression has an aggregation level

The engine needs to infer a **level** for every sub-expression, alongside its data type:

| Level        | Produced by                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `constant`   | Literals, parameters, functions of only constants                                                                             |
| `row`        | Field references, row functions of row inputs, **FIXED LOD results**                                                          |
| `aggregate`  | `SUM(...)`, `AVG(...)`, … over row or constant inputs                                                                         |
| `table-calc` | Table calc functions over aggregate inputs. It behaves as `aggregate` for mixing purposes and is evaluated after aggregation. |
| `view-lod`   | INCLUDE and EXCLUDE results. They are row-shaped but depend on the view's dimensions, so you must aggregate them in the view. |

Combination rules:

1. `constant` mixes with anything and takes the other side's level.
2. `row` combined with `aggregate` in one operator, function or `IF` is an **error**: "Cannot mix aggregate and non-aggregate arguments with this function." For example `IF [Sales] > SUM([Sales]) THEN …` is an error.
3. An aggregate of an aggregate is an error: `SUM(AVG([Sales]))` gives "Argument to SUM (an aggregate function) is already an aggregation…". Write a nested LOD or a table calc instead.
4. A table-calc function needs `aggregate` (or `constant`) arguments. `RUNNING_SUM([Sales])` is an error. `RUNNING_SUM(SUM([Sales]))` is fine.
5. A dimension on the view does **not** make that dimension's row-level field usable in an aggregate calc. `SUM([Sales]) / [Region]` is an error even with Region on Rows. Wrap it: `ATTR([Region])`, `MIN([Region])`.
6. An LOD's inner expression (after `:`) must be `aggregate`. The result of a FIXED LOD is `row`, so `[Sales] / {FIXED [Region] : SUM([Sales])}` is a valid **row-level** calc.
7. LOD dimension declarations must be `row` level. They cannot be aggregates. Whether arbitrary row expressions such as `{FIXED YEAR([Date]) : …}` are allowed, or only field references, is **[unverified]**.
8. A table calc is not allowed inside an LOD expression.
9. LOD expressions can be nested: `{FIXED [Region] : AVG({INCLUDE [Category] : SUM([Sales])})}`.

### 2.2 Where each level is computed

- **Row-level** calcs are computed per source row, before aggregation. They are pushed into the query and act like a new column. A row-level calc can be used as a dimension or a measure.
- **Aggregate** calcs are computed per mark, at the view's level of detail, which is the combination of dimensions on Rows, Columns, Marks (Color, Detail, …), and Pages.
- **Ratio of sums vs sum of ratios.** A row-level ratio such as `[Profit]/[Sales]` that you then `SUM` is almost always wrong. The aggregate `SUM([Profit])/SUM([Sales])` is the correct margin. The UI default aggregation for a row-level measure calc is `SUM`.

### 2.3 Worked example: row vs aggregate

Calc `Big Sale` = `[Sales] >= 200` (row-level boolean dimension), using `Sales`:

| #      | Sales | Big Sale |
| ------ | ----: | -------- |
| 3      |   200 | TRUE     |
| 4      |   250 | TRUE     |
| 7      |   300 | TRUE     |
| 8      |   220 | TRUE     |
| others |  <200 | FALSE    |

The view `Big Sale` × `SUM(Sales)` gives TRUE = 970 and FALSE = 450.

Calc `Big Region` = `SUM([Sales]) >= 710` (aggregate boolean). Its value depends on the view:

- View by Region: East (700) is FALSE, West (720) is TRUE.
- View by Region × Year: every cell is FALSE, because no cell reaches 710.

So the same aggregate calc gives different answers at different levels of detail. This is why an aggregate calc **cannot** be used as a dimension.

---

## 3. Table calculations

### 3.1 Model

A table calc runs **after** aggregation, over the result table of marks that the query returns (the "virtual table"). The two concepts that matter:

- **Addressing**: the dimensions the calc _moves along_. They define the order of marks within one computation.
- **Partitioning**: the dimensions that _split_ the table. The calc restarts in each partition.

Every dimension in the view is in exactly one of these two sets. The UI offers shorthands:

| "Compute using"                              | Addressing                     | Partitioning                                |
| -------------------------------------------- | ------------------------------ | ------------------------------------------- |
| Table (across)                               | all dims on Columns            | all dims on Rows                            |
| Table (down)                                 | all dims on Rows               | all dims on Columns                         |
| Table (across then down)                     | Columns dims, then Rows dims   | none                                        |
| Table (down then across)                     | Rows dims, then Columns dims   | none                                        |
| Pane (down)                                  | innermost Rows dim             | outer Rows dims + all Columns dims          |
| Pane (across)                                | innermost Columns dim          | outer Columns dims + all Rows dims          |
| Pane (down then across) / (across then down) | innermost dims of both         | outer dims                                  |
| Cell                                         | none                           | all dims, so each mark is its own partition |
| Specific Dimensions                          | checked dims (in listed order) | unchecked dims                              |

With **Specific Dimensions** you also get:

- **At the level**: the addressing level where the calc actually steps. Deeper dims are rolled into the same position **[unverified: exact semantics]**.
- **Restarting every**: moves an addressing dim into the partition while keeping it in the order.
- **Sort order**: the order to address in. It defaults to the view order, or can be a field's aggregate.

The default for most quick table calcs is **Table (across)**. In practice it also depends on which shelves hold dimensions **[unverified]**.

Pane-based options are stored in the workbook relative to the layout. Specific Dimensions is stored by field name, which survives rearranging the shelves. This matters for our spec: store addressing as an explicit list of field ids, and treat the layout shorthands as UI sugar that resolves to that list.

Positional functions available inside a partition: `INDEX()` (1-based), `FIRST()` (offset to the first row, ≤ 0), `LAST()` (offset to the last row, ≥ 0), `SIZE()`, and `LOOKUP(expr, offset)` (NULL when out of range). `WINDOW_*(expr, start, end)` takes offsets relative to the current row. The default window is the whole partition, which is `FIRST()` to `LAST()`.

Densification: table calcs see only the marks that exist. If a Region × Year combination has no rows, it has no mark, and `LOOKUP(…, -1)` skips it. Tableau sometimes densifies (fills in missing marks) depending on the field types and shelves. Those rules are complex and **[unverified]**. For v1 we should not densify, and should state that.

### 3.2 Quick table calcs and their formulas

| Quick calc            | Equivalent formula                                                                      |
| --------------------- | --------------------------------------------------------------------------------------- |
| Running total         | `RUNNING_SUM(SUM([Sales]))`                                                             |
| Difference            | `ZN(SUM([Sales])) - LOOKUP(ZN(SUM([Sales])), -1)`                                       |
| Percent difference    | `(ZN(SUM([Sales])) - LOOKUP(ZN(SUM([Sales])), -1)) / ABS(LOOKUP(ZN(SUM([Sales])), -1))` |
| Percent of total      | `SUM([Sales]) / TOTAL(SUM([Sales]))`                                                    |
| Rank                  | `RANK(SUM([Sales]))` (descending by default)                                            |
| Percentile            | `RANK_PERCENTILE(SUM([Sales]))`                                                         |
| Moving average        | `WINDOW_AVG(SUM([Sales]), -2, 0)` (previous 2 + current)                                |
| YTD total             | `RUNNING_SUM(SUM([Sales]))` partitioned by year                                         |
| Year-over-year growth | percent difference addressed along a date's year level                                  |

`TOTAL(expr)` versus `WINDOW_SUM(expr)`: `TOTAL` recomputes the aggregate over the **underlying rows** of the partition. `WINDOW_*` aggregates the **marks**. They agree for `SUM`, `MIN` and `MAX`. They differ for `AVG` and `COUNTD`, where TOTAL gives the true average while WINDOW_AVG gives an average of averages **[unverified: TOTAL is documented as using the underlying data; edge cases untested]**.

### 3.3 Worked examples: Region × Year

The view has Region on Rows, Year on Columns, and `SUM(Sales)` as text. The base marks are:

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |  300 |  400 |
| West   |  380 |  340 |

**Running total, Table (across)**: addresses Year and partitions by Region.

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |  300 |  700 |
| West   |  380 |  720 |

**Running total, Table (down)**: addresses Region and partitions by Year.

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |  300 |  400 |
| West   |  680 |  740 |

**Running total, Table (across then down)**: addresses Year then Region, with no partition. The order is East-2023, East-2024, West-2023, West-2024.

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |  300 |  700 |
| West   | 1080 | 1420 |

**Percent of total, Table (across then down)**: a single partition with total 1420.

| Region |   2023 |   2024 |
| ------ | -----: | -----: |
| East   | 21.13% | 28.17% |
| West   | 26.76% | 23.94% |

**Percent of total, Table (across)**: the total is per Region (East 700, West 720).

| Region |   2023 |   2024 |
| ------ | -----: | -----: |
| East   | 42.86% | 57.14% |
| West   | 52.78% | 47.22% |

**Difference, Table (across)**: compares with the previous Year in the same Region.

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   | NULL | +100 |
| West   | NULL |  −40 |

**Percent difference, Table (across)**

| Region | 2023 |    2024 |
| ------ | ---: | ------: |
| East   | NULL | +33.33% |
| West   | NULL | −10.53% |

**Rank, Table (down)**: ranks Regions within each Year, descending.

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |    2 |    1 |
| West   |    1 |    2 |

**Rank, Table (across then down)**: ranks over all 4 marks.

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |    4 |    1 |
| West   |    2 |    3 |

**Moving average, previous 1 + current, Table (across)**: `WINDOW_AVG(SUM([Sales]), -1, 0)`

| Region | 2023 | 2024 |
| ------ | ---: | ---: |
| East   |  300 |  350 |
| West   |  380 |  360 |

The first mark has no previous value, so its window is just itself. A WINDOW function shrinks the window at the partition edge and does not return NULL there.

### 3.4 Rank tie handling

Values `50, 40, 40, 30`, descending:

| Value | `RANK` (competition) | `RANK_MODIFIED` | `RANK_DENSE` | `RANK_UNIQUE` |     `RANK_PERCENTILE` |
| ----: | -------------------: | --------------: | -----------: | ------------: | --------------------: |
|    50 |                    1 |               1 |            1 |             1 | 1.00 **[unverified]** |
|    40 |                    2 |               3 |            2 |             2 | 0.67 **[unverified]** |
|    40 |                    2 |               3 |            2 |             3 | 0.67 **[unverified]** |
|    30 |                    4 |               4 |            3 |             4 | 0.00 **[unverified]** |

How `RANK_UNIQUE` breaks a tie (data order or something else) is **[unverified]**. `RANK_PERCENTILE` defaults to ascending, and its exact formula is **[unverified]**: the values above assume `(n − rank) / (n − 1)`. NULLs are left out of ranking and get a NULL rank **[unverified]**.

### 3.5 Worked example: addressing with three dimensions

The view has Region and Category on Rows (in that order), Year on Columns, and `SUM(Sales)`. The base marks are:

| Region | Category  | 2023 | 2024 |
| ------ | --------- | ---: | ---: |
| East   | Furniture |  100 |  150 |
| East   | Tech      |  200 |  250 |
| West   | Furniture |   80 |  120 |
| West   | Tech      |  300 |  220 |

**Running total, Pane (down)**: addresses Category and partitions by Region and Year.

| Region | Category  | 2023 | 2024 |
| ------ | --------- | ---: | ---: |
| East   | Furniture |  100 |  150 |
| East   | Tech      |  300 |  400 |
| West   | Furniture |   80 |  120 |
| West   | Tech      |  380 |  340 |

**Running total, Table (down)**: addresses Region then Category and partitions by Year.

| Region | Category  | 2023 | 2024 |
| ------ | --------- | ---: | ---: |
| East   | Furniture |  100 |  150 |
| East   | Tech      |  300 |  400 |
| West   | Furniture |  380 |  520 |
| West   | Tech      |  680 |  740 |

**Running total, Specific Dimensions = {Region}**: addresses Region and partitions by Category and Year. The calc steps East → West _within each Category_, even though the rows are displayed grouped by Region.

| Region | Category  | 2023 | 2024 |
| ------ | --------- | ---: | ---: |
| East   | Furniture |  100 |  150 |
| East   | Tech      |  200 |  250 |
| West   | Furniture |  180 |  270 |
| West   | Tech      |  500 |  470 |

**Running total, Specific Dimensions = {Region, Category} with "Restarting every Region"**: this gives the same result as Pane (down).

### 3.6 Table calcs and filters

Table calcs run after every regular filter. So:

- A dimension filter `Region = East` with percent of total (Table down) makes East 100%. The total is recomputed over what is left.
- To **hide** marks without changing totals, filter on a table calc, for example `LOOKUP(MIN([Region]), 0)`. Table calc filters run last and do not remove rows from the computation (see section 4.4).

---

## 4. Level of detail (LOD) expressions

### 4.1 Semantics

```
{ FIXED   [d1], [d2] : AGG(expr) }   computed at exactly d1×d2, independent of the view
{ INCLUDE [d1]       : AGG(expr) }   computed at (view dims ∪ d1), then aggregated up to the view
{ EXCLUDE [d1]       : AGG(expr) }   computed at (view dims − d1), then copied down to the view
{ AGG(expr) }                        same as { FIXED : AGG(expr) }, over the whole table
```

|                        | FIXED                                                                                                 | INCLUDE                        | EXCLUDE                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------- |
| Depends on view dims   | No                                                                                                    | Yes                            | Yes                                               |
| Result field kind      | **Dimension** when the aggregated field is a dimension (`{FIXED : MIN([Date])}`), otherwise a measure | Measure                        | Measure                                           |
| Level for calc mixing  | `row`                                                                                                 | `view-lod`                     | `view-lod`                                        |
| Sees dimension filters | **No** (only context, data source, extract)                                                           | Yes                            | Yes                                               |
| Typical use            | cohorts, first purchase, % of a fixed total, customer-level facts                                     | average of per-subgroup totals | % of a coarser total, difference from the average |

Implementation model, matching Tableau's documented behavior as I understand it:

- **FIXED**: run a subquery `GROUP BY d1, d2` over the context-filtered data, then join the result back to every source row on `d1, d2`. The result is a new row-level column. Aggregating it in the view with `SUM` **multiplies it by the number of joined rows** (see 4.2).
- **INCLUDE / EXCLUDE**: compute the dimension set for each view (`view dims ∪ include` or `view dims − exclude`), run a subquery at that level over the dimension-filtered data, then join to the view's marks. For EXCLUDE, each mark gets exactly one value, so `SUM`, `AVG`, `MIN` and `MAX` of it all give that value. For INCLUDE, the view aggregation (`SUM`, `AVG`, …) rolls the finer rows up.

### 4.2 Worked examples: FIXED

**% of region total**, at Region × Category:

```
Region Total = { FIXED [Region] : SUM([Sales]) }    -- East 700, West 720 on every row
Share        = SUM([Sales]) / MIN([Region Total])
```

| Region | Category  | SUM(Sales) | MIN(Region Total) |  Share |
| ------ | --------- | ---------: | ----------------: | -----: |
| East   | Furniture |        250 |               700 | 35.71% |
| East   | Tech      |        450 |               700 | 64.29% |
| West   | Furniture |        200 |               720 | 27.78% |
| West   | Tech      |        520 |               720 | 72.22% |

**Pitfall (expected behavior, not a bug):** `SUM([Region Total])` by Category adds the joined value once per row.

| Category  |          SUM(Region Total) |
| --------- | -------------------------: |
| Furniture | 700+700+720+720 = **2840** |
| Tech      | 700+700+720+720 = **2840** |

**Cohort (first year)**, using `Orders`:

```
First Year = { FIXED [Customer] : MIN([Year]) }   -- a dimension
```

| Customer | First Year |
| -------- | ---------- |
| Ann      | 2023       |
| Bob      | 2024       |
| Cid      | 2023       |
| Dee      | 2024       |

The view has First Year on Rows, Year on Columns, and `SUM(Sales)`:

| First Year | 2023 | 2024 |
| ---------- | ---: | ---: |
| 2023       |  250 |  200 |
| 2024       |    — |  270 |

`COUNTD([Customer])` by First Year gives 2023 = 2 and 2024 = 2.

**Table-scoped**: `{ SUM([Sales]) }` = 1420 on every row. `SUM([Sales]) / MIN({SUM([Sales])})` gives the share of the grand total that is independent of the view.

**Row-level use of FIXED**: `[Sales] / {FIXED [Region] : SUM([Sales])}` is legal (row ÷ row). For row 1 it gives 100/700 = 14.29%.

### 4.3 Worked examples: INCLUDE and EXCLUDE

**INCLUDE**: the average Category total per Region. The view is by Region.

```
AVG({ INCLUDE [Category] : SUM([Sales]) })
```

The inner level is Region × Category: East-Furn 250, East-Tech 450, West-Furn 200, West-Tech 520.

| Region | AVG(INCLUDE Category) | AVG(Sales) (row-level, for contrast) |
| ------ | --------------------: | -----------------------------------: |
| East   |     (250+450)/2 = 350 |                          700/4 = 175 |
| West   |     (200+520)/2 = 360 |                          720/4 = 180 |

The same calc on a view by Region × Category gives 250, 450, 200 and 520, because INCLUDE of a dim that is already in the view adds nothing.

**EXCLUDE**: the region total beside the yearly value. The view is Region × Year.

```
Region Total (view) = SUM({ EXCLUDE [Year] : SUM([Sales]) })
Share of region     = SUM([Sales]) / SUM({ EXCLUDE [Year] : SUM([Sales]) })
```

| Region | Year | SUM(Sales) | EXCLUDE Year | Share of region |
| ------ | ---- | ---------: | -----------: | --------------: |
| East   | 2023 |        300 |          700 |          42.86% |
| East   | 2024 |        400 |          700 |          57.14% |
| West   | 2023 |        380 |          720 |          52.78% |
| West   | 2024 |        340 |          720 |          47.22% |

This matches "Percent of total, Table (across)" from 3.3. The difference is that it is computed in the query, before table calcs, so it can be filtered on, used in other aggregates and used in LODs.

EXCLUDE of a dim that isn't in the view does nothing.

### 4.4 LOD and filters: order of operations

From Tableau's help ([Order of Operations](https://help.tableau.com/current/pro/desktop/en-us/order_of_operations.htm), [Filters and LOD](https://help.tableau.com/current/pro/desktop/en-us/calculations_calculatedfields_lod_filters.htm)):

```
1. Extract filters
2. Data source filters
3. Context filters
4. FIXED LOD expressions
5. Dimension filters (including Top N and conditional filters, and set-based filters)
6. INCLUDE / EXCLUDE LOD expressions
7. Measure filters
8. Table calculations, totals, forecasts
9. Table calculation filters (hide marks only)
10. Reference lines, trend lines
```

Confirmed by the docs:

- FIXED ignores dimension filters and respects context, data source and extract filters.
- INCLUDE and EXCLUDE come after dimension filters.
- Top N and plain dimension filters run _at the same time_ unless one of them is promoted to context.
- Table calc filters run last and don't remove underlying rows.

**[unverified]**:

- Where sets, Top N and conditional filters sit relative to FIXED. Older diagrams show them in one step with FIXED.
- Where data blending sits (after dimension filters).
- Where totals sit relative to measure filters.

**Worked example.** Add the filter `Category = Tech`, with the view by Region:

| Calc                                               | Category filter as dimension filter     | Category filter as context filter |
| -------------------------------------------------- | --------------------------------------- | --------------------------------- |
| `SUM([Sales])`                                     | East 450, West 520                      | East 450, West 520                |
| `MIN({FIXED [Region] : SUM([Sales])})`             | **East 700, West 720** (filter ignored) | East 450, West 520                |
| `SUM({EXCLUDE [Category] : SUM([Sales])})`         | East 450, West 520                      | East 450, West 520                |
| `SUM([Sales]) / TOTAL(SUM([Sales]))`, Table (down) | East 46.39%, West 53.61%                | same                              |

(450 / 970 = 46.39% and 520 / 970 = 53.61%.)

**Top N interaction.** Use `Sales`, view by Region and Category, with the filter "Top 2 Region × Category by SUM(Sales)" plus a filter `Region = East`:

- Both as plain filters: Top N is computed over all 4 combinations, giving {West-Tech 520, East-Tech 450}. The Region filter then keeps only East-Tech, so **1 mark** shows.
- Region as context: Top N runs over East only, giving {East-Tech 450, East-Furn 250}, so **2 marks** show.

---

## 5. Parameters

A parameter is a **workbook-global, single-valued** variable that users control. It is not tied to a data source.

| Property                      | Values                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Data type                     | float, integer, string, boolean, date, datetime                                                                |
| Allowable values              | All; List (value plus display alias, can be filled from a field); Range (min, max, step) for numbers and dates |
| Current value                 | One value. There is **no multi-select**.                                                                       |
| Value when the workbook opens | Fixed, or taken from a field's aggregate ("dynamic parameter", which refreshes on open)                        |
| Display format                | Number and date format                                                                                         |

Where parameters can be used:

- In calcs, as `[Parameters].[Name]`. Their level is `constant`.
- As the N in a Top N filter or set.
- As a bin size.
- As a reference line, band or distribution value.
- As the target of a **parameter action**, where a mark click or hover sets the value from a field.

Worked example: dimension swap.

```
Param [Break down by]  : string, list = {"Region", "Category"}
Calc  [Breakdown]      = CASE [Parameters].[Break down by]
                           WHEN "Region"   THEN [Region]
                           WHEN "Category" THEN [Category]
                         END
```

With Breakdown on Rows and `SUM(Sales)`:

- Parameter = "Region" gives East 700 and West 720.
- Parameter = "Category" gives Furniture 450 and Tech 970.

All `CASE` branches must return the same type.

Worked example: threshold.

```
Param [Min Sale] : integer, range 0..500 step 50, current = 200
Calc  [Above]    = SUM([Sales]) >= [Parameters].[Min Sale]
```

At Region × Category with Min Sale = 300, the Furniture rows are FALSE and the Tech rows (450, 520) are TRUE.

---

## 6. Sets

A set is a named **subset of a dimension's members**. In the view it acts as a boolean dimension, `IN` or `OUT`.

| Kind            | Definition                                                                   | Updates when data changes        |
| --------------- | ---------------------------------------------------------------------------- | -------------------------------- |
| Fixed (manual)  | A hand-picked member list, made from the dialog or a mark selection          | No                               |
| Conditional     | Members for which an aggregate condition holds, such as `SUM([Sales]) > 600` | Yes                              |
| Top / Bottom N  | The top N members by an aggregate. N can be a parameter.                     | Yes                              |
| Combined        | Union, intersection or difference of two sets on the **same** dimension      | Follows its inputs               |
| Multi-dimension | A set over a combination of dims (Region × Category)                         | Fixed sets only **[unverified]** |

Sets are evaluated after context filters, so they respect context and ignore dimension filters **[unverified: same caveat as 4.4]**.

Using a set:

- On a shelf, it shows **In/Out** (one row each). Its alternative display mode, "Show Members in Set", acts as a filter.
- On the Filters shelf, it keeps IN members by default. You can switch it to keep OUT.
- In a calc it is a row-level boolean: `IF [Top Regions] THEN [Region] ELSE "Other" END`.
- **Set actions** change membership interactively: Assign (replace), Add, or Remove the selected marks.

Worked example: conditional set `Big Regions` = Region where `SUM([Sales]) > 710`.

| Region | SUM(Sales) | In Big Regions |
| ------ | ---------: | -------------- |
| East   |        700 | OUT            |
| West   |        720 | IN             |

`IF [Big Regions] THEN "Big" ELSE "Small" END` applied to `Sales` rows: rows 5–8 are "Big" and rows 1–4 are "Small".

Combined example: `Top 1 Category by Sales` = {Tech} and `Furniture only` = {Furniture}.

- Union = {Furniture, Tech}
- Intersect = {}
- `Top 1` except `Furniture only` = {Tech}

---

## 7. Groups

A group is a **static mapping from a dimension's members to group labels**. It produces a new dimension `[Field] (group)`.

- You create one in a dialog or by selecting marks or headers and choosing Group.
- Members you don't assign either keep their own name or go into an **"Other"** bucket ("Include Other" option).
- You can group a dimension or a bin field. Grouping a measure directly is not possible.
- A group is row-level. It is equivalent to a `CASE` calc and should be implemented as one:

```
Category (group) = CASE [Category]
                     WHEN "Furniture" THEN "Hard goods"
                     WHEN "Tech"      THEN "Hard goods"
                     ELSE [Category]           -- or "Other" when Include Other is on
                   END
```

Worked example: with Region grouped as `{East, West} → "All US"`, `SUM(Sales)` by `Region (group)` gives All US = 1420.

Groups and LOD: a group is a row-level dimension, so it can be used in an LOD dim list, for example `{FIXED [Region (group)] : SUM([Sales])}` **[unverified]**.

---

## 8. Bins

A bin turns a numeric **measure** into a discrete dimension `[Field (bin)]` of equal-width buckets.

```
bin(x) = FLOOR(x / size) * size        -- each bin is labeled by its lower bound
```

- `size` is fixed or a parameter. Tableau suggests a default size from the data range and row count. The formula is believed to be `number of bins = 3 + log2(n) * ln(n)`, which is **[unverified]**.
- Bins start at a multiple of `size` (anchored at 0), not at the minimum value **[unverified]**. Negative values follow `FLOOR`, so −1 with size 10 goes in bin −10.
- A NULL value gets a NULL bin.
- "Show missing values" on the bin header fills in empty bins, which is a form of densification.
- A continuous histogram is `COUNT` of rows by bin.

Worked example: `Sales (bin)` with size 100 on the 8 `Sales` rows.

| Bin | Members       | COUNT | SUM(Sales) |
| --: | ------------- | ----: | ---------: |
|   0 | 80            |     1 |         80 |
| 100 | 100, 150, 120 |     3 |        370 |
| 200 | 200, 250, 220 |     3 |        670 |
| 300 | 300           |     1 |        300 |

Note that a bin of a row-level field bins **row** values, not aggregated marks. Binning an aggregate such as "customers by total sales" needs `{FIXED [Customer] : SUM([Sales])}` as the input to the bin. Using `Orders`, customer totals are Ann 150, Bob 200, Cid 300 and Dee 70. With size 100 that gives bins 0:{Dee}, 100:{Ann}, 200:{Bob} and 300:{Cid}. Whether a bin can be made directly on an LOD calc is **[unverified]**, though it is a common pattern in community posts.

---

## 9. Hierarchies and drill down/up

- A **hierarchy** is an ordered list of dimensions from one data source, such as `Geography: Region → Category`. A dimension belongs to at most one hierarchy.
- On a shelf, a hierarchy field shows a **+** (drill down) or **−** (drill up) control. Drilling down **adds the next level** to the same shelf, right after the current field. Drilling up **removes** the deeper levels. The view's level of detail changes, so aggregates and INCLUDE/EXCLUDE LODs recompute. FIXED LODs do not.
- **Dates** have a built-in hierarchy: Year → Quarter → Month → Day (→ Hour → Minute → Second for datetimes). Each level can be a discrete **date part** (`DATEPART`, where "Month" means January to December across years) or a continuous **date value** (`DATETRUNC`, where "Month" means each actual month).
- Table calcs that use Specific Dimensions: after a drill, the newly added dimension is added to the addressing or the partitioning. Which one it goes to is **[unverified]**.

Worked example: hierarchy `Region → Category`, `SUM(Sales)`:

- Collapsed: East 700, West 720.
- Drill down on Region: Rows become Region, Category, giving East-Furn 250, East-Tech 450, West-Furn 200, West-Tech 520.
- `AVG({INCLUDE [Category] : SUM([Sales])})` gives 350 and 360 collapsed, and 250, 450, 200 and 520 expanded (see 4.3).

---

## 10. Implications for our engine and spec (for #10, #14)

1. **Two-phase type checker.** Infer `(dataType, level)` for every node, using section 2.1. Reject mixed levels at parse or bind time with Tableau-like messages. This is cheap and catches most user errors early.
2. **Evaluation pipeline**, in this order: context filters → FIXED subqueries joined to rows → row-level calcs → dimension, Top N and set filters → INCLUDE/EXCLUDE subqueries at view-derived levels → aggregate per mark → measure filters → table calcs per partition → table calc filters. This is section 4.4 as a pipeline.
3. **Spec representation.**
   - Table calc addressing should be stored as an explicit ordered list of field ids plus `restartEvery` and `atLevel`. The layout shorthands (Table/Pane/Cell) are UI that resolves to that list.
   - Parameters live at workbook scope.
   - Sets, groups and bins are derived fields on the data source, each with a typed definition. A group compiles to `CASE` and a bin to `FLOOR`.
4. **No densification in v1.** Document that table calcs operate on existing marks only.
5. **Test fixtures.** Sections 0, 3, 4 and 8 are written so they can become golden tests directly. Each table is an `(input rows, view spec, expected marks)` triple.

---

## Sources

- Tableau Help, [Tableau's Order of Operations](https://help.tableau.com/current/pro/desktop/en-us/order_of_operations.htm)
- Tableau Help, [Filters and Level of Detail Expressions](https://help.tableau.com/current/pro/desktop/en-us/calculations_calculatedfields_lod_filters.htm)
- Tableau Help, [Create Level of Detail Expressions](https://help.tableau.com/current/pro/desktop/en-us/calculations_calculatedfields_lod.htm)
- Tableau Help, [Use Context Filters](https://help.tableau.com/current/pro/desktop/en-us/filtering_context.htm)
- Tableau Help, [Types of Calculations](https://help.tableau.com/current/pro/desktop/en-us/calculations_calculatedfields_understand_types.htm)
- Tableau Help, [Create Parameters](https://help.tableau.com/current/pro/desktop/en-us/parameters_create.htm)
- Tableau Help, [Functions by category](https://help.tableau.com/current/pro/desktop/en-us/functions_all_categories.htm)

All other claims come from working knowledge of the product. Anything I could not trace to the pages above and am not confident about is marked **[unverified]**. None of the worked numbers were checked in a live Tableau instance. They follow from the semantics described here, so a single test session should confirm or correct them.
