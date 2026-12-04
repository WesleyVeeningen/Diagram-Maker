# Recon: data connections and the field model

Research for [DM-1 / #2](https://github.com/WesleyVeeningen/Diagram-Maker/issues/2). Feeds the worksheet spec (#10).

This covers how Tableau's data layer works, written from public sources: Tableau's help pages, the Polaris paper, and Tableau's own blog. We copy how it **works**, not how it looks.

**How to read this**

- Every claim points to a source. The numbers like [S3] go to the [Sources](#sources) list at the bottom.
- **[unverified]** marks a claim no source we read confirms. It comes from memory or from a third-party guide. Check it before building on it.
- Each topic follows the same order: what it does, the rules, a worked example, edge cases.
- [Section 6](#6-what-this-means-for-our-spec) turns the findings into decisions for the spec.

**Sample data used in the examples**

```
Orders                          OrderLines                      Customers
OrderID CustID Date       Ship  OrderID Product Sales Qty      CustID Name   Segment
O1      C1     2024-01-05  10   O1      A       100   2        C1     Ada    Consumer
O2      C1     2024-02-11  20   O1      B        50   1        C2     Bo     Corporate
O3      C2     2024-02-20   5   O2      A        30   1        C3     Cy     Consumer
```

Note the gaps: O3 has no order lines, and C3 has no orders.

---

## Contents

1. [Connections and the data source page](#1-connections-and-the-data-source-page)
2. [Combining tables: relationships, joins, unions, blending](#2-combining-tables)
3. [Cleaning in the data source: Data Interpreter, pivot, split](#3-cleaning-data-interpreter-pivot-split)
4. [The field model: data type, role, discrete/continuous, aggregation](#4-the-field-model)
5. [How a field's role decides what it draws](#5-how-a-fields-role-decides-what-it-draws)
6. [What this means for our spec](#6-what-this-means-for-our-spec)
7. [Sources](#sources)

---

## 1. Connections and the data source page

### 1.1 Connectors

**What it does.** A connector reads data from one kind of source. Tableau groups them roughly as follows:

| Group                  | Examples                                                                                            | Notes                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Files                  | Excel, text/CSV, JSON, PDF, spatial files, statistical files (SAS/SPSS/R), Tableau extract (.hyper) | Only Excel, text, PDF and Google Sheets get Data Interpreter and pivot [S10][S11]. |
| Servers / databases    | SQL Server, PostgreSQL, MySQL, Oracle, Snowflake, BigQuery, Redshift, ...                           | Queries run in the database ("live") or are pulled into an extract [S6].           |
| Published data sources | A data source shared on Tableau Server/Cloud                                                        | Default properties are locked. Changing them needs a local copy [S14].             |
| Cube (OLAP)            | Microsoft Analysis Services, ...                                                                    | The data source page has no left pane and no data grid [S5].                       |

The exact connector list changes with each release, so it is **[unverified]** as a complete list. The groups are what matter.

**Rules**

- **Custom SQL** is a query you write that stands in for a table. Tableau's help says custom SQL usually runs slower than the queries Tableau writes itself, and suggests an extract so the query runs only once [S6].
- **Initial SQL** runs once when the connection opens. It exists, but its details are **[unverified]**.
- One data source can mix **several connections**, for example an Excel sheet joined to a SQL table. This is a cross-database join and is **[unverified]** in detail. When a second connection is added, the "join null values to null values" option turns off again [S8].

### 1.2 Live vs. extract

**What it does.** You choose this on the data source page [S6].

- **Live** connects straight to the source. Every change to the view sends a new query to the database.
- **Extract** is "a compressed snapshot of data stored locally and loaded into memory as required" [S6]. It is stored as a `.hyper` file (**[unverified]** for the version history).

**Rules**

|            | Live                    | Extract                                                                                                     |
| ---------- | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| How fresh  | Current with the source | As of the last refresh [S7]                                                                                 |
| Speed      | As fast as the database | Usually faster [S7]                                                                                         |
| Offline    | No                      | Yes (third-party guide, **[unverified]**)                                                                   |
| Custom SQL | Runs on every query     | Runs once at extract time [S6]                                                                              |
| Refresh    | Not needed              | Full, or incremental on a column that only grows (**[unverified]**)                                         |
| Shrinking  | Not available           | Extract filters, row limits, "aggregate data for visible dimensions", hide unused fields (**[unverified]**) |

**Worked example.** A 50M-row Snowflake table behind a dashboard that is checked daily. Pick an extract that refreshes every night, filtered to the last 2 years: the views stay fast, and the data is at most 1 day old. For an operations screen that must show the last minute, pick live and accept the database's speed.

**Edge cases**

- An extract of a data source built with relationships can be stored as **logical tables** (one table per logical table) or as **physical tables**. Which choices are allowed depends on the joins (**[unverified]**).
- The icon next to the data source name in the Data pane changes when an extract is in use (third-party guide, **[unverified]**).

### 1.3 The data source page

**What it does.** This is where a data source is built before any worksheet uses it. It has four areas [S5]:

1. **Left pane.** Shows the connections, and the tables or sheets in each one. Cube sources have no left pane.
2. **Canvas.** Tables are dragged here. It has two layers. The **logical layer** shows by default; the **physical layer** opens when you double-click a logical table [S1][S5].
3. **Data grid.** Shows the first 1,000 rows. It also allows _semantic_ edits that leave the source untouched: rename, hide, sort, aliases, calculations, and changing type and role [S5].
4. **Metadata grid.** One row per field: name, type, source table, remote name. It shows by default for cube sources and some extract-only sources [S5].

**Edge cases**

- Edits on this page (renames, hidden fields, aliases, type changes) belong to the **data source**, not the source data. Every worksheet that uses the data source sees them.
- Web authoring has a smaller version of this page [S17]. For example, there is no split menu on the web; you write a `SPLIT()` calculation instead [S12].

---

## 2. Combining tables

Tableau's data model has two layers [S1]:

```
Data source
└── Logical layer:   tables linked by RELATIONSHIPS ("noodles")     ← default view
    └── each logical table
        └── Physical layer: tables merged by JOINS and UNIONS into one flat table
```

"Logical tables remain distinct (normalised), not merged in the data source" [S1]. A logical table can hold a single physical table, or several physical tables joined or unioned together [S1].

### 2.1 Relationships (logical layer)

**What it does.** A relationship says _which fields match_ between two logical tables. It does not say _how to join them_. The join is picked later, for each view, from the fields the view uses [S2]. Relationships came in with Tableau 2020.2 [S3].

**Rules**

- **Relationships don't have a join type.** Tableau picks the join type during analysis, based on the fields in the view [S2].
- **Each measure keeps its native level of detail.** Measures are aggregated at the level of their own table _before_ the tables are combined, so values are not duplicated. "You don't need to use LOD expressions such as FIXED to deduplicate" [S2][S3].
- **Unmatched measure values are kept.** With the default performance setting, Tableau keeps every value of a measure even when it has no match on the other side [S2][S3].
- **Views with only dimensions use inner joins.** If a view has no measures, unmatched dimension values are hidden. To get them back, add a measure from that dimension's table, or use _Analysis > Table Layout > Show Empty Rows/Columns_ [S4][S3].
- **Each table gets its own count.** There is no single "Number of Records" field. Each logical table gets a `TableName (Count)` field [S4][S18].
- **The model is a tree.** The logical tables form a tree from one root table. You can't relate a table to itself, and you can't make a loop of relationships (**[unverified]**, from memory of the help on relating tables [S9]).
- **The matching fields** are one or more pairs of fields, compared with operators such as `=`, `<`, `>`. A relationship calculation can be used as one side (**[unverified]** for the exact list of operators).

**Performance options** (cardinality and referential integrity) [S13][S19]

| Option                           | Values                                 | Default            | Effect                                                                                                                                               |
| -------------------------------- | -------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cardinality, each side           | One / Many                             | Many               | Tells Tableau if a value is unique on that side, so it can skip work.                                                                                |
| Referential integrity, each side | Some records match / All records match | Some records match | _Some_ → Tableau uses outer joins to fetch dimension values for a measure. _All_ → it uses inner joins, and acts as if the key fields have no nulls. |

- Defaults are many-to-many and _some records match_. "These default settings are a safe choice and provide the most flexibility" [S13].
- **Edge case:** if you claim _all records match_ when that is false, values get dropped [S13].
- "By default, Tableau will never join null keys" [S13].

**Worked example.** Relate `Orders` and `OrderLines` on `OrderID`, and `Orders` and `Customers` on `CustID`. Defaults for everything.

| View                                | Result                        | Why                                                                                                                                                                                                |
| ----------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name on Rows, SUM(Ship)             | Ada **30**, Bo **5**          | Ship is added up at the `Orders` level, so it is not repeated once per order line. Cy has no orders, so the measure has no row for Cy. **[unverified]**: whether Cy shows up as an empty row here. |
| Name on Rows, SUM(Ship), SUM(Sales) | Ada 30 / 180, Bo 5 / _(null)_ | Each measure keeps its own level. O3 has no lines, so Bo's Sales is empty but Bo's Ship is still there.                                                                                            |
| Name, Product on Rows (no measure)  | Ada-A, Ada-B                  | Only dimensions → inner join. Bo and Cy disappear.                                                                                                                                                 |
| Name on Rows, `Customers (Count)`   | Ada 1, Bo 1, Cy 1             | The measure comes from the `Customers` table itself, so all of its rows are kept.                                                                                                                  |

### 2.2 Joins (physical layer)

**What it does.** A join merges two physical tables into one flat table, before any view is built. You open it by double-clicking a logical table on the canvas [S1][S8].

**Rules**

- Four join types: **inner, left, right, full outer**. Not every database supports all four [S8].
- The **join clause** is one or more pairs of fields, compared with `=`, `<>`, `<`, `<=`, `>`, `>=` (**[unverified]** for the full list of operators).
- **Join calculations** fix keys that don't line up, such as a mismatched type or format: click the join icon, then _Create Join Calculation_ [S8].
- **Null keys don't match** by default. "When join fields contain nulls, most databases return data without the rows that contain the null values." For a single Excel, text or Salesforce connection, _Data > Join null values to null values_ changes this. Adding a second connection turns it off again [S8].
- Joins **can duplicate values** when the tables are at different levels of detail. Tableau's own advice: "if you aren't sure what join type you want to use … use relationships" [S8].
- Unmatched values show as **null** in the data grid. If one side is _all_ null, the keys never matched [S16].

**Worked example.** The same data, but this time `Orders` is joined to `OrderLines` on `OrderID`:

```
INNER JOIN              LEFT JOIN (Orders ⟕ OrderLines)
OrderID Ship Product Sales   OrderID Ship Product Sales
O1      10   A       100     O1      10   A       100
O1      10   B        50     O1      10   B        50
O2      20   A        30     O2      20   A        30
                             O3       5   null    null
SUM(Ship) = 40               SUM(Ship) = 45
```

The real total of Ship is 10 + 20 + 5 = **35**. The join repeats O1's Ship once per line (+10), and the inner join also loses O3 (−5). This is the duplication problem that relationships solve. Fixing it after a join needs something like `{FIXED [OrderID]: MIN([Ship])}`.

**Edge cases**

- Joining tables from **different connections** (cross-database) works, but some options are lost, for example null-to-null joins [S8].
- A join where one side has the same key twice multiplies the rows. Tableau gives no warning; the data grid is where you spot it [S16].

### 2.3 Unions (physical layer)

**What it does.** A union stacks rows from tables that have the same shape, for example `Sales2023` on top of `Sales2024` [S15].

**Rules**

- **Columns match by name.** If a name doesn't match, Tableau makes a separate column and fills the gaps with nulls. _Merge Mismatched Fields_ combines the selected columns into one [S15].
- Tableau adds **generated fields** that say where each row came from, such as `Sheet` and `Table Name`. They can be used as join keys [S15]. With a **wildcard** union over files, a `Path` field is added too (**[unverified]**).
- A **manual** union lists the tables. A **wildcard** union takes every table or file whose name matches a pattern, so a new file in the folder is picked up when the data is refreshed [S15].
- For a named range in Excel, the `Sheet` field is null [S15].

**Worked example.**

```
Sales2023.csv            Sales2024.csv             Union
Region Amount            Region amount             Region Amount amount Table Name
North  10                North  12           →     North  10     null   Sales2023.csv
                                                   North  null   12     Sales2024.csv
```

Upper- and lower-case names count as different here (**[unverified]**: whether the match is case-sensitive). After _Merge Mismatched Fields_ on Amount and amount, you get one `Amount` column holding 10 and 12.

### 2.4 Data blending (between data sources)

Blending isn't part of one data source's model, but it is part of the data layer. One worksheet uses a **primary** data source and one or more **secondary** ones. They are linked on shared dimensions (the "linking fields"). Values from the secondary source are aggregated to the linking level and then left-joined onto the primary (**[unverified]**: from memory, not from a source we read). Polaris did the same thing with _layers_, one per data source [S20 §4.1]. Tableau now suggests relationships for most cases (**[unverified]** as an official recommendation). Details such as the primary/secondary rules and the link icon are **[unverified]**.

---

## 3. Cleaning: Data Interpreter, pivot, split

### 3.1 Data Interpreter

**What it does.** It finds the real table inside a messy spreadsheet: it skips title rows, blank rows and footnotes, and merges headers that span several rows. It works for **Excel, CSV, PDF and Google Sheets** only [S10].

**Rules**

- The option (_Use Data Interpreter_) appears only when Tableau finds sub-tables or extra formatting. If the file is already clean, the option doesn't show [S10].
- It **does not change the source file**. The cleaning applies to every table in that connection [S10].
- You can open a review file that shows what it kept and removed (**[unverified]**).
- It can't pivot. Use pivot for that [S10, third-party note].
- Size limits, for example no Data Interpreter for files with more than 2,000 columns, appear on the Japanese and Chinese pages only, so they're **[unverified]** [S10].

**Worked example.**

```
Row 1:  "ACME Quarterly Report"        ← title, removed
Row 2:  (blank)                         ← removed
Row 3:  Region | Q1   | Q2              ← detected as the header
Row 4:  North  | 10   | 12
Row 5:  South  | 8    | 9
Row 6:  "* Figures in k€"               ← footnote, removed
```

### 3.2 Pivot (columns → rows)

**What it does.** It turns a wide table (one column per period) into a long one. You select several columns, right-click, and choose _Pivot_ [S11].

**Rules**

- Available for Excel, text, Google Sheets and PDF. For other sources, write the pivot in custom SQL [S11].
- The selected columns turn into two new fields, **`Pivot Field Names`** (the old column headers, a string) and **`Pivot Field Values`** (the cells). Both can be renamed (**[unverified]** for the exact names; they match common use).
- The columns you pivot need compatible types. Mixing them makes the values column a string (**[unverified]**).

**Worked example.** Continuing from 3.1:

```
Region Q1 Q2   →   Region  Pivot Field Names  Pivot Field Values
North  10 12       North   Q1                 10
South  8  9        North   Q2                 12
                   South   Q1                 8
                   South   Q2                 9
```

Now _Quarter_ is a dimension and _Value_ is a measure. That's the shape the shelf model needs.

### 3.3 Split

**What it does.** It splits a string field into several fields at a separator [S12].

**Rules**

- **Automatic split** guesses a common separator. **Custom split** lets you pick the separator and keep the first N, last N, or all parts [S12].
- It makes **up to 10 new fields**. The limit depends on the connection type [S12].
- The new fields are calculations built on `SPLIT()`. In web authoring you write that calculation yourself [S12].
- The new fields are named `<Field> - Split 1`, `- Split 2`, ... (**[unverified]**).

**Worked example.** `Name = "Lovelace, Ada"` with a custom split on `", "`, keeping all parts → `Name - Split 1 = "Lovelace"`, `Name - Split 2 = "Ada"`.

**Edge cases**

- Rows with fewer parts get null in the extra fields (**[unverified]**).
- If the separator is also inside a value (`"Smith, Jr., John"`), the split is wrong. Nothing warns you.

---

## 4. The field model

Each field has **four separate properties**. Mixing them up is the most common mistake people make with Tableau, and the "blue = dimension" myth comes from it [S14].

| Property                           | Values                                                                                                                        | Decides                                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Data type**                      | string, number (whole/decimal), date, date & time, boolean, geographic role, plus generated types such as cluster group [S21] | Which functions and conversions are allowed. Whether the field _can_ be continuous.            |
| **Role**                           | dimension / measure                                                                                                           | Whether the field **groups** the data (dimension) or gets **aggregated** (measure) [S14][S22]. |
| **Discrete / continuous**          | discrete (blue) / continuous (green)                                                                                          | Whether it draws **headers** or an **axis**, a palette or a gradient (see §5) [S14].           |
| **Default aggregation** (measures) | SUM, AVG, MEDIAN, COUNT, COUNTD, MIN, MAX, ...                                                                                | Which aggregation it gets when dropped into a view [S22][S23].                                 |

### 4.1 Data types

**Rules**

- Tableau **guesses the type** from the source. You can change it in the Data pane or the data source page by clicking the type icon [S21].
- A column in Excel, Access or CSV that **mixes types** is set to one type, and values that don't fit become null. How Tableau picks the winning type (for example from the first N rows) is **[unverified]** [S21].
- **Casting rules**: a boolean can become an integer, float or string, but _not_ a date. `STR([Postal Code])` turns a number into a string [S24].
- A **geographic role** (Country, State, City, Postcode, ...) goes on top of a string or number field and gives it generated `Latitude (generated)` / `Longitude (generated)` fields (**[unverified]** for the field names).

**Edge cases**

- Postcodes and IDs that look like numbers get read as numbers. Leading zeros are lost and they default to SUM. Changing the type to string and the role to dimension fixes it.
- Dates stored as strings need a type change, or `DATEPARSE`/`DATE`. If the conversion fails, the result is null (**[unverified]** for the exact behavior per locale).

### 4.2 Dimensions and measures

**Rules**

- When you connect, Tableau **sets the role from the data type**. Numbers become measures; strings, dates and booleans become dimensions. You can change it with _Convert to Dimension/Measure_ [S14].
- **Dimensions are not aggregated.** Their values become the groups (the "level of detail") of the view. **Measures are aggregated by default** [S22].
- Polaris maps them this way: dimensions ≈ independent variables, measures ≈ dependent variables. "By default, dimensions of the database are interpreted as independent variables and measures as dependent variables" [S20 §4.2].
- Polaris treated every ordinal field as a dimension and every quantitative field as a measure [S20 §3]. Tableau **separated** these two properties, and that is where the 2×2 below comes from [S14].
- _Measure Names_ and _Measure Values_ are generated fields that let several measures share one axis or one table (**[unverified]** for their full behavior; the spec issue should cover it).
- Tableau may tag numbers that look like IDs (names such as `ID`, `Key`, `Code`) as dimensions automatically. This is **[unverified]**: plan for numbers to become measures unless the user changes them.

### 4.3 Discrete vs. continuous

**Rules**

- **Color = discrete/continuous, not dimension/measure.** Blue means discrete; green means continuous [S14].
- **Strings and booleans can't be continuous** [S14].
- Date and number _dimensions_ can be either. _Measures_ can be either too [S14].
- By default, dimensions are discrete and measures are continuous [S14].
- **Dates come in as discrete date parts** (YEAR, QUARTER, MONTH ... as labels). Picking a **continuous** date option uses _truncations_ instead (for example "March 2020"), and those make an axis [S25].

**The 2×2** (with real examples)

|               | **Discrete** (blue)                                                       | **Continuous** (green)                                                                                                                |
| ------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Dimension** | `Region`, `YEAR(Date)`: groups, and draws headers                         | `Date` as a truncated day, a numeric `Age` dimension: groups, and draws an axis with **one mark per distinct value** (not aggregated) |
| **Measure**   | `SUM(Sales)` made discrete: aggregated, and its **values become headers** | `SUM(Sales)`: aggregated, and draws an axis                                                                                           |

**Worked example: discrete vs. continuous month** [S25]

- `MONTH(Date)` (discrete date part): 12 headers, Jan to Dec. January 2023 and January 2024 **fall into one January column**. Good for spotting seasons.
- `MONTH(Date)` (continuous truncation): one time axis, Jan 2023 → Feb 2024. Each month of each year is its own point. Good for a trend line.

### 4.4 Default aggregation

**Rules**

- A new measure gets **SUM** by default. That's the Polaris default too: "If the user has not selected an aggregation operator for a measure, that measure is assigned the default aggregation operator (SUM)" [S20 §6.3].
- You change it with _Default Properties > Aggregation_ on a measure [S23].
- The default can be set for any measure **except a calculation that already aggregates**, for example `AVG([Discount])` [S23].
- It is used **automatically when the measure is dropped into a view**. The pill can then be given another aggregation for that one view [S23][S20 §5.1].
- **On a published data source, default properties are locked.** You need a local copy to change them [S23].
- _Analysis > Aggregate Measures_ can be switched off. Then every row becomes its own mark (**[unverified]** for exactly how this interacts with the level of detail).
- Using `COUNT`/`COUNTD` on a _dimension_ turns it into a measure, which is quantitative. Polaris notes that this "will change the field type (to quantitative) and thus change the table configuration" [S20 §5.1].
- Latitude/longitude measures default to AVG (**[unverified]**).

**Other default properties** (aliases, colors, shapes, sort, number format, comment) can also be set per field [S23]. Their exact list is **[unverified]** and outside the scope of this issue.

---

## 5. How a field's role decides what it draws

This section matters most for the spec. Tableau's model comes from the **Polaris table algebra** [S20 §4].

### 5.1 Headers vs. axes

The core rule, in the paper's words: "Ordinal fields will partition the table into rows and columns, whereas quantitative fields will be spatially encoded as axes within the panes" [S20 §4.1]. In Tableau's terms: **a discrete field on Rows/Columns makes headers; a continuous field makes an axis** [S14][S25].

The algebra [S20 §4.1]:

- **Operands.** A discrete field `A` stands for the ordered set of its values `{a1 … an}`. A continuous field `P` stands for the one-item set `{P}`.
- **Operators**, from highest priority to lowest:

| Operator          | Meaning                                      | Example                                                                                             |
| ----------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `×` cross         | Cartesian product. Every combination.        | `Quarter × Month` → 4 × 12 = 48 entries ("12 entries for each quarter")                             |
| `/` nest          | Only the combinations that exist in the data | `Quarter / Month` → "those months within each quarter, resulting in three entries for each quarter" |
| `+` concatenation | Ordered union, placed side by side           | `Sales + Profit` → two axes next to each other                                                      |

- Every shelf expression reduces to one **ordered set** (the "normalized set form"). Each entry is a list of values followed by quantitative field names. Each entry becomes **one row, column or layer** of the table [S20 §4.1].
- Polaris has a **third axis (z / layers)** too, for overlaying data sources [S20 §4.1]. Today that is closest to dual axis and blending (**[unverified]** as an exact match).

**How Tableau shelves map to the algebra** (**[unverified]**: Tableau's UI hides the operators; this is our reading)

- Several discrete pills on one shelf, left to right → **nested** headers, outer to inner. Tableau shows only the combinations that exist, so it acts like `/`. _Show Empty Rows/Columns_ acts more like `×`.
- Discrete pills followed by a continuous pill → headers, with an axis inside each pane (`A × P`).
- Two continuous pills on one shelf → **concatenated** axes, side by side (`P + Q`). This is the "small multiples of measures" layout.

**Worked example** (Orders joined to OrderLines, to keep it simple)

| Columns                                            | Rows                                  | Result                                                                                          |
| -------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `Product` (discrete)                               | `SUM(Sales)` (continuous)             | Headers A, B. One vertical axis. A bar per product: A=130, B=50.                                |
| `Product`                                          | `Segment`                             | No axis anywhere. A text table, one cell per combination.                                       |
| `SUM(Sales)`                                       | `SUM(Ship)`                           | One pane with a horizontal _and_ vertical axis. One mark, because no dimension splits the data. |
| `SUM(Sales)`                                       | `SUM(Ship)`, with `OrderID` on Detail | Same axes, one mark per order (a scatter plot).                                                 |
| `YEAR(Date)` discrete, then `MONTH(Date)` discrete | `SUM(Sales)`                          | Nested headers 2024 › Jan, Feb. One axis.                                                       |
| `MONTH(Date)` continuous                           | `SUM(Sales)`                          | One time axis, with points at Jan 2024 and Feb 2024.                                            |

### 5.2 Pane types and the default mark

Polaris sorts each pane by the field types on its two axes [S20 §4.2]:

| Pane family                              | Typical graphics (from Polaris)                         | Notes                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Ordinal–ordinal** (no axis)            | Table of numbers, or table of marks (heat map, circles) | "The cardinality of the record set in each pane has little effect on the overall structure" [S20 §4.2.1]. |
| **Ordinal–quantitative** (one axis)      | Bar (clustered/stacked), dot plot, Gantt                | More than one record per pane → extra structure, for example stacking [S20 §4.2.2].                       |
| **Quantitative–quantitative** (two axes) | Scatter plot, map (lat/long)                            | [S20 §4.2.3]                                                                                              |

The mark set in Polaris: rectangle, circle, glyph, text, Gantt bar, line, polygon, image [S20 §4.2].

**Tableau's "Automatic" mark type** chooses from these [S26]. Our reading of the rules, all **[unverified]** because the Show Me paper (S26) refused automated download:

| Pane                              | Automatic mark                           |
| --------------------------------- | ---------------------------------------- |
| No axis (only discrete fields)    | Text (Square once something is on Color) |
| One axis, the other side discrete | Bar                                      |
| One axis is a continuous **date** | Line                                     |
| Two continuous axes               | Circle/Shape (a scatter plot)            |
| Lat/long from a geographic role   | Map / filled map                         |

### 5.3 The Marks card: role decides the encoding

Polaris's default mappings [S20 §4.3]:

| Encoding        | Discrete field                                                         | Continuous field                                                                |
| --------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Color**       | A palette "well separated in the color spectrum, predominantly on hue" | A gradient that varies "only one psychophysical variable, such as hue or value" |
| **Size**        | Allowed, but the domain should be "at most four or five values"        | A "linear map from the field domain to the area of the mark"                    |
| **Shape**       | Cleveland's shapes for ordinal data                                    | n/a (shape is discrete only, **[unverified]** for Tableau)                      |
| **Orientation** | At most ~6 categories (≥30° apart)                                     | Linear                                                                          |

In Tableau, the legend follows the same split: a discrete field on Color gets a categorical legend, and a continuous one gets a gradient legend (**[unverified]**, from experience).

**Detail, Label, Tooltip.** A **dimension** on any Marks-card slot (Detail, Color, Size, Label, ...) **adds to the level of detail**: more marks, without headers. A **measure** there is aggregated at the existing level of detail and only encodes something (**[unverified]** as a stated rule, but it follows from §4.2 and Polaris's grouping step [S20 §6.3]).

### 5.4 The level of detail and the query

In Polaris, the visual spec compiles to queries in three steps [S20 §6]:

1. **Filter** the records.
2. **Partition** them into panes by the discrete values on rows, columns and layers.
3. **Within each pane**, `GROUP BY` the dimensions in use and aggregate the measures, applying aggregate filters (for example `SUM(Profit) > 500`) here, because they can only run after aggregating [S20 §6.3].

**What it comes down to.** The **dimensions in the view** (on any shelf or the Marks card) set the grouping. The **measures** are aggregated over each group. **Each group becomes one mark**, unless the measures aren't aggregated.

### 5.5 Edge cases

- **A continuous dimension** (for example an `Age` number used as a dimension) gives an axis but still splits the data: one mark per age. A **discrete measure** gives headers whose labels are aggregated numbers.
- A discrete field placed **after** a continuous one on the same shelf: how Tableau draws this is **[unverified]**. Check it in Tableau before writing the spec.
- **Showing empty rows:** with only dimensions, the combinations that don't exist are hidden (nest, `/`). With a relationship model this also comes from the inner join [S4].
- **Too many headers.** Crossing several high-cardinality dimensions explodes the number of panes. Tableau warns before drawing very large views (**[unverified]**). We need a limit too.

---

## 6. What this means for our spec

These are proposals for #10, not decisions. Per the parallel-work rules, the spec in `src/spec` is changed through its own PR.

1. **Store the four field properties separately**: `dataType`, `role` (dimension|measure), `kind` (discrete|continuous), `defaultAggregation`. Check the allowed combinations: string and boolean → discrete only.
2. **Use the algebra internally.** A shelf is an ordered list of pills. Lowering it to Polaris expressions (`×`, `/`, `+`) gives a precise meaning for headers, panes and axes, and makes the layout testable without drawing anything.
3. **Pane type comes from field kinds**, not from a chart picker: O-O, O-Q or Q-Q. An "Automatic" mark type is then a small lookup table (§5.2).
4. **Level of detail** = every dimension anywhere in the view. The query is `GROUP BY lod` and aggregates the measures (§5.4).
5. **Start the data model with one flat table** (a CSV upload is enough). Add unions and joins next. Relationships are the hardest part (aggregating per table, choosing the join per view) and can come later. The data model should still keep _logical tables_ as a separate idea, so relationships can be added without breaking anything.
6. **Cleaning steps** (pivot, split, rename, change type) are a list of transforms stored with the data source. They never change the raw file.
7. **Default aggregation SUM.** Numbers become measures, everything else dimensions. ID-like numbers stay measures until the user changes them; maybe add a hint for those.
8. **Dates** need two modes: date part (discrete) and truncation (continuous). This affects the spec directly.

### Open questions to check in Tableau itself

All of these are marked **[unverified]** above, and each changes the spec:

- How a discrete field placed after a continuous one on a shelf is drawn (§5.5).
- The exact rules for the Automatic mark type (§5.2). The Show Me paper [S26] has them; we couldn't download it automatically.
- Whether a relationship view with only measures shows dimension values that have no rows (Cy in §2.1).
- The rules for Measure Names / Measure Values.

---

## Sources

Tableau help pages are the `current/pro/desktop/en-us` versions unless noted. Read 2026-12-04.

- [S1] Tableau Help, _The Tableau Data Model_ — https://help.tableau.com/current/pro/desktop/en-us/datasource_datamodel.htm
- [S2] Tableau Help, _How Relationships Differ from Joins_ — https://help.tableau.com/current/server-linux/en-gb/datasource_relationships_learnmorepage.htm
- [S3] Tableau Blog, _Relationships: Data modeling in Tableau_ (2020) — https://tableau.com/blog/relationships-tableau-data-model; and _Relationships part 2: tips and tricks_ — https://www.tableau.com/blog/relationships-part-2-tips-and-tricks
- [S4] Tableau Help, _How Analysis Works for Data Sources that Use Relationships_ — https://help.tableau.com/current/pro/desktop/en-gb/datasource_multitable_analysis_overview.htm
- [S5] Tableau Help, _Data Source Page_ — https://help.tableau.com/current/pro/desktop/en-us/environment_datasource_page.htm
- [S6] Tableau Help, _Test Your Data and Use Extracts_ — https://help.tableau.com/current/pro/desktop/en-us/perf_extracts.htm
- [S7] Tableau Blog, _Tableau Cloud tips: Extracts, live connections, & cloud data_ — https://tableau.com/blog/tableau-cloud-tips-extracts-live-connections-cloud-data
- [S8] Tableau Help, _Join Your Data_ — https://help.tableau.com/current/pro/desktop/en-us/joining_tables.htm
- [S9] Tableau Help, _Relate Your Data_ — https://help.tableau.com/current/pro/desktop/en-us/relate_tables.htm
- [S10] Tableau Help, _Clean Data from Excel, CSV, PDF, and Google Sheets with Data Interpreter_ — https://help.tableau.com/current/pro/desktop/en-us/data_interpreter.htm
- [S11] Tableau Help, _Pivot Data from Columns to Rows_ — https://help.tableau.com/current/pro/desktop/en-gb/pivot.htm
- [S12] Tableau Help, _Split a Field into Multiple Fields_ — https://help.tableau.com/current/pro/desktop/en-us/split.htm
- [S13] Tableau Help, _Optimize Relationship Queries Using Performance Options_ — https://help.tableau.com/current/pro/desktop/en-us/datasource_relationships_perfoptions.htm
- [S14] Tableau Help, _Dimensions and Measures, Blue and Green_ — https://help.tableau.com/current/pro/desktop/en-us/datafields_typesandroles.htm
- [S15] Tableau Help, _Union Your Data_ — https://help.tableau.com/current/pro/desktop/en-us/union.htm
- [S16] Tableau Help, _Review Join Results in the Data Grid_ — https://help.tableau.com/current/pro/desktop/en-us/joins_review_data_grid.htm; and _Troubleshoot Joins_ — https://help.tableau.com/current/pro/desktop/en-gb/joins_troubleshoot.htm
- [S17] Tableau Help, _Prepare Data on the Web_ — https://help.tableau.com/current/pro/desktop/en-us/creator_data_prep.htm
- [S18] Tableau Help (2018.3), _Don't Be Scared of Relationships_ — https://help.tableau.com/v2018.3/pro/desktop/en-us/datasource_dont_be_scared.htm
- [S19] Tableau Help, _Cardinality and Referential Integrity_ — https://help.tableau.com/current/pro/desktop/en-us/cardinality_and_ri.htm
- [S20] C. Stolte, D. Tang, P. Hanrahan, _Polaris: A System for Query, Analysis, and Visualization of Multidimensional Relational Databases_, IEEE TVCG 8(1), 2002 — https://graphics.stanford.edu/papers/polaris_extended/ (PDF read; section numbers refer to it). The earlier InfoVis 2000 version is at https://graphics.stanford.edu/papers/polaris/
- [S21] Tableau Help, _Data Types_ — https://help.tableau.com/current/pro/desktop/en-us/datafields_typesandroles_datatypes.htm
- [S22] Tableau Help, _Data Aggregation in Tableau_ — https://help.tableau.com/current/pro/desktop/en-us/calculations_aggregation.htm
- [S23] Tableau Help, _Edit Default Settings for Fields_ — https://help.tableau.com/current/pro/desktop/en-us/datafields_fieldproperties.htm
- [S24] Tableau Help, _Type Conversion_ — https://help.tableau.com/current/pro/desktop/en-us/functions_functions_typeconversion.htm
- [S25] Tableau Help, _Continuous Dates_ — https://help.tableau.com/current/pro/desktop/en-us/dates_continuous.htm; and _Dates and Times_ — https://help.tableau.com/current/pro/desktop/en-us/dates.htm
- [S26] J. Mackinlay, P. Hanrahan, C. Stolte, _Show Me: Automatic Presentation for Visual Analysis_, IEEE TVCG 13(6), 2007 — https://www.tableau.com/research/publications/show-me-automatic-presentation-visual-analysis (PDF returned HTTP 403 to automated download, so it was **not read**)
