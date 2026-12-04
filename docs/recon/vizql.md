# VizQL recon: shelves, Marks card, Show Me and table algebra

Research for DM-2 / [#3](https://github.com/WesleyVeeningen/Diagram-Maker/issues/3). Unblocks #10 and #17.

This doc covers how Tableau's view builder **works**, so we can rebuild the behaviour. It is not about how it looks. Nothing here should end up in the product as Tableau branding, icons or screenshots.

**Legend.** A claim marked **[unverified]** comes from memory, a secondary source or inference, and was not checked against Tableau's current help or the Polaris paper. Check those before you build on them. Unmarked claims come from Tableau's help pages or the Polaris papers and patents listed under [Sources](#sources).

---

## 1. Mental model in one paragraph

The user drops **fields** onto **shelves**. The Rows and Columns shelves each hold an expression in a small **table algebra**. When you evaluate those two expressions you get the **pane grid**: the row and column headers, plus whether each pane has an axis. Every discrete field anywhere in the view (Rows, Columns, Pages, and the Marks card's Color, Size, Shape, Detail and Path) sets the **level of detail (LOD)**, which is the `GROUP BY` of one aggregate query. Continuous measures become aggregates in the `SELECT`. Dimension filters become `WHERE`, and measure filters become `HAVING`. The result rows are split into panes by their header values. Inside each pane, one row becomes one **mark**. The mark type and the Marks card encodings decide how each mark is drawn.

```
shelves ──► table algebra (x, y, [z]) ──► pane grid (headers + axes)
   │                                             ▲
   └─► LOD = every discrete field ──► SQL GROUP BY ──► rows ──► partition into panes ──► marks
```

## 2. Shelves

| Shelf          | Role                 | Algebra / SQL effect                                                                                                                                                                                                                              |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Columns**    | Horizontal structure | Expression `x`. Discrete fields make column headers. A continuous field makes a horizontal axis.                                                                                                                                                  |
| **Rows**       | Vertical structure   | Expression `y`. Discrete fields make row headers. A continuous field makes a vertical axis.                                                                                                                                                       |
| **Filters**    | Restrict data        | A dimension filter becomes `WHERE` (row level). A filter on an aggregated measure becomes `HAVING`.                                                                                                                                               |
| **Pages**      | One view per member  | Adds the field to the `GROUP BY` and shows one member at a time (a play control animates through them). Polaris called this the third axis of partitioning. **[unverified]** whether Tableau sends one query for all pages or one query per page. |
| **Marks card** | Per-mark encodings   | Discrete fields on it join the LOD (`GROUP BY`) but **do not** add panes. Continuous fields are aggregated and mapped to a visual channel.                                                                                                        |

### Discrete/continuous is what matters, not dimension/measure

The Polaris paper types fields as **ordinal (O)** or **quantitative (Q)**. In Tableau that maps to **discrete** (blue pill, makes headers) versus **continuous** (green pill, makes axes). This is a separate axis from **dimension/measure**, which decides aggregation:

|                            | Discrete (O, headers)                                             | Continuous (Q, axis)                                            |
| -------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| **Dimension** (grouped by) | `Region`, `YEAR(Order Date)`                                      | `DAY(Order Date)` as a continuous date, a raw numeric dimension |
| **Measure** (aggregated)   | `SUM(Sales)` converted to discrete, which gives headers per value | `SUM(Sales)`                                                    |

Rule for us: **the pane grid depends only on O versus Q. The `GROUP BY` depends on dimension versus measure.** Dates are special because the same field can be discrete (`YEAR`, date part) or continuous (`YEAR` truncated, date value).

## 3. Marks card

### Encodings (the drop targets on the card)

| Encoding                                          | Accepts       | Discrete field does                                                                                     | Continuous field does                                     | Notes                                                                                                                  |
| ------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Color**                                         | any           | Categorical palette, one color per member, adds to LOD                                                  | Sequential or diverging ramp                              | Present for all mark types.                                                                                            |
| **Size**                                          | any           | Ordered sizes, adds to LOD                                                                              | Size scale                                                | Not meaningful for Text in the usual sense (it scales the font). **[unverified]** for Line (it sets the stroke width). |
| **Label** (called **Text** when the mark is Text) | any           | Shows the value, adds to LOD                                                                            | Shows the aggregate                                       | For the Text mark it _is_ the mark.                                                                                    |
| **Detail**                                        | any           | Adds to LOD only, with no visual channel                                                                | Aggregate, used for tooltips or LOD only **[unverified]** | Splits marks without encoding them.                                                                                    |
| **Tooltip**                                       | any           | Shown on hover. **Does not** add to LOD **[unverified]** (for a dimension it aggregates with `ATTR()`). | Shown on hover                                            |                                                                                                                        |
| **Shape**                                         | discrete only | One glyph per member, adds to LOD                                                                       | n/a                                                       | Only shown when the mark type is Shape.                                                                                |
| **Path**                                          | any           | Sets the order in which points join                                                                     |                                                           | Only shown for Line and Polygon.                                                                                       |
| **Angle**                                         | measure       |                                                                                                         | Sets the slice size                                       | Only shown for Pie.                                                                                                    |

The visible encodings depend on the mark type: Shape only appears for Shape, Path only for Line and Polygon, Angle only for Pie.

### Mark types

`Automatic, Bar, Line, Area, Square, Circle, Shape, Text, Map, Pie, Gantt Bar, Polygon, Density`.

### How "Automatic" picks a mark

Tableau's help says the automatic mark type depends on the **innermost** fields on Rows and Columns:

| Innermost Rows × Columns             | Automatic mark                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| measure × measure (Q × Q)            | **Shape** (older help), shown as circles **[unverified]** whether it is still Shape or now Circle          |
| dimension × measure (O × Q)          | **Bar**                                                                                                    |
| date × measure (continuous date × Q) | **Line**                                                                                                   |
| only dimensions (O × O), or nothing  | **Text** **[unverified]**. The text shows `Abc` until a measure goes on Label.                             |
| O × O plus a measure on Color        | **Square** (heat map) **[unverified]**                                                                     |
| generated Latitude × Longitude       | **Map** (filled if the geo role is a polygon such as country or state, otherwise circles) **[unverified]** |

Our proposed deterministic rule set (for #10):

```
inner(x), inner(y) = last field of each shelf expression (or none)
if isGeo(x, y)                       -> map
if Q(x) && Q(y)                      -> circle
if (Q(x) && isContinuousDate(y)) or (Q(y) && isContinuousDate(x)) -> line
if Q(x) || Q(y)                      -> bar
if colorIsQ                          -> square
else                                 -> text
```

## 4. Table algebra (Polaris)

Source: Stolte, Tang and Hanrahan, _Polaris: A System for Query, Analysis and Visualization of Multidimensional Relational Databases_ (IEEE TVCG 2002), plus the matching patents.

### Operands

- **Ordinal field `A`** evaluates to the ordered set of its domain members, each a 1-tuple: `A = {(a1), (a2), …}`.
- **Quantitative field `P`** evaluates to a set with one element, the field name itself: `P = {(P)}`. It does not expand into values, because it becomes an axis.

### Operators (precedence from highest to lowest: dot, cross, nest, concatenation; parentheses override)

| Operator          | Symbol | Definition                                                                  | Notes                                                                                                         |
| ----------------- | ------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Concatenation** | `+`    | Ordered union: tuples of the left operand, then tuples of the right operand | Associative, not commutative. Works on O and Q.                                                               |
| **Cross**         | `×`    | Cartesian product: every left tuple joined with every right tuple           | Associative, not commutative. `A × P` = each member of `A` with its own `P` axis.                             |
| **Nest**          | `/`    | Like cross, but keeps **only combinations that appear in the data**         | O operands only. `Quarter / Month` gives 3 months per quarter. `Quarter × Month` gives 12 months per quarter. |
| **Dot**           | `.`    | Nest using a declared **hierarchy** rather than the fact data               | Avoids missing members when the data has gaps (for example a month with no sales).                            |

### From shelf to expression (how Tableau builds the algebra implicitly)

Users don't type operators. Tableau infers them from shelf placement **[unverified as a formal rule; it matches observed behaviour]**:

1. Discrete fields placed one after another on a shelf: **nest**. The headers show only combinations that exist, unless _Show Empty Rows/Columns_ is on, which behaves like **cross**.
2. A continuous field after discrete fields: **cross** (`Region × SUM(Sales)` means one axis per region).
3. Two or more continuous fields on the same shelf: **concatenation** (`SUM(Sales) + SUM(Profit)`, one axis each, stacked).
4. **Dual axis** on two concatenated measures: they become **layers** (the Polaris `z` / layer expression) sharing one pane, with independent or synchronised axes.
5. Discrete fields on the Marks card do not appear in `x` or `y`. They only extend the LOD.

### From expression to pane grid

1. Evaluate `x` and `y` to their normalised sets of tuples.
2. Split each tuple into its **ordinal prefix** (header values) and any **Q field** (axis).
3. Column panes = number of distinct column tuples. Row panes = number of distinct row tuples. The grid is `rows × cols`.
4. A pane has a vertical axis if its row tuple ends in a Q field, and a horizontal axis if its column tuple does. With no Q on either side, the pane is a cell (a text or square mark).
5. With concatenation of Q fields, each Q field is its own row (or column) of panes with its own axis.

### From expression to SQL

```
LOD      = ordinal fields in x ∪ y ∪ z ∪ Pages ∪ (discrete fields on Color/Size/Shape/Label/Detail/Path)
MEASURES = Q fields in x ∪ y ∪ z ∪ (continuous fields on the Marks card), each with its aggregation

SELECT  <LOD>, <AGG(m) for m in MEASURES>
FROM    <source>
WHERE   <dimension filters>
GROUP BY <LOD>
HAVING  <measure filters>
```

Then partition the result by the header columns into panes. Polaris generated one query per distinct set of fields needed across panes and sorted or partitioned the results client side **[unverified; detail from memory of the paper]**. For our engine one query per layer is simpler, because concatenated measures share the same LOD.

Filter order in Tableau, from first to last, affects where a predicate lands: extract → data source → context → `FIXED` LOD and Top N → dimension (`WHERE`) → `INCLUDE`/`EXCLUDE` → measure (`HAVING`) → table calc filters. **[unverified for the exact order of Top N against FIXED; it matches Tableau's "Order of Operations" page as remembered]**

---

## 5. Worked examples

All examples use a Superstore-like table `orders(order_date, region, segment, category, sub_category, customer, sales, profit, quantity)`.
Notation: `x` = Columns expression, `y` = Rows expression, `Q` = quantitative/continuous, `O` = ordinal/discrete.

### Ex 1. Bar chart

- **Shelves:** Columns `Category` · Rows `SUM(Sales)` · Marks Automatic
- **Algebra:** `x = Category` = `{(Furniture),(Office),(Tech)}`; `y = Sales` = `{(Sales)}`
- **SQL:** `SELECT category, SUM(sales) FROM orders GROUP BY category`
- **Mark:** O × Q → Bar
- **Pane grid:** 1 × 3, shared vertical Sales axis, one bar per pane

```
        Furniture | Office | Tech
Sales ┃   ▇▇     |  ▇     |  ▇▇▇
```

### Ex 2. Text table (crosstab)

- **Shelves:** Rows `Region` · Columns `YEAR(Order Date)` (discrete) · Label `SUM(Sales)`
- **Algebra:** `y = Region` (4 tuples), `x = YEAR` (4 tuples), no Q fields
- **SQL:** `SELECT region, EXTRACT(YEAR FROM order_date) AS yr, SUM(sales) FROM orders GROUP BY region, yr`
- **Mark:** O × O → Text
- **Pane grid:** 4 × 4 cells, one number each

```
         2021  2022  2023  2024
Central   …     …     …     …
East      …     …     …     …
South     …     …     …     …
West      …     …     …     …
```

### Ex 3. Nesting (only combinations that exist)

- **Shelves:** Rows `Category`, `Sub-Category` · Columns `SUM(Profit)`
- **Algebra:** `y = Category / SubCategory` (17 tuples, not 3 × 17 = 51); `x = Profit`
- **SQL:** `SELECT category, sub_category, SUM(profit) FROM orders GROUP BY category, sub_category`
- **Mark:** Bar (horizontal)
- **Pane grid:** 17 × 1, nested row headers, shared horizontal Profit axis

```
Furniture  Bookcases  ┃▇
           Chairs     ┃▇▇▇
           …
Technology Phones     ┃▇▇▇▇
```

### Ex 4. Cross against nest

- **Shelves:** Columns `YEAR(Order Date)`, `Region` with _Show Empty Columns_ on · Rows `SUM(Sales)`
- **Algebra:** `x = YEAR × Region`. Every year × every region, even with no sales (as with `/`, but padded).
- **SQL:** same `GROUP BY yr, region`. Missing combinations are **padded client side** from the cross product of each field's domain (a separate `SELECT DISTINCT` per field, or a dot hierarchy) **[unverified how Tableau fills the gaps]**.
- **Pane grid:** 1 × (years × regions), with empty panes where the data has none

```
       2021            | 2022           …
     C   E   S   W     | C   E   S   W
Sales▇   ▇       ▇     | ▇   ▇   ▇   ▇      ← 2021/South empty but kept
```

### Ex 5. Concatenation (two measures, stacked axes)

- **Shelves:** Columns `MONTH(Order Date)` (continuous) · Rows `SUM(Sales)`, `SUM(Profit)`
- **Algebra:** `x = Month` (Q); `y = Sales + Profit` = `{(Sales),(Profit)}`
- **SQL:** one query, `SELECT DATE_TRUNC('month', order_date) AS m, SUM(sales), SUM(profit) FROM orders GROUP BY m`
- **Mark:** continuous date × Q → Line
- **Pane grid:** 2 × 1, each row its own vertical axis, shared horizontal time axis

```
Sales  ┃ ╱╲╱‾╲╱
Profit ┃ ‾╲_╱‾
        ───────── Month
```

### Ex 6. Scatter plot with Detail

- **Shelves:** Columns `SUM(Sales)` · Rows `SUM(Profit)` · Detail `Customer`
- **Algebra:** `x = Sales`, `y = Profit`, both Q, so a single pane. LOD = {Customer}
- **SQL:** `SELECT customer, SUM(sales), SUM(profit) FROM orders GROUP BY customer`
- **Mark:** Q × Q → Circle/Shape. Without Detail the LOD would be empty, giving **one** dot (the grand total).
- **Pane grid:** 1 × 1, one dot per customer

```
Profit ┃   ·  ·
       ┃ ·  ·   ·
       ┗━━━━━━━━━ Sales
```

### Ex 7. Small multiples (O × Q cross on both shelves)

- **Shelves:** Columns `Region`, `SUM(Sales)` · Rows `Segment`, `Category`
- **Algebra:** `x = Region × Sales` (4 tuples, each with a Sales axis); `y = Segment / Category` (3 × 3 = 9 tuples)
- **SQL:** `SELECT region, segment, category, SUM(sales) FROM orders GROUP BY region, segment, category`
- **Mark:** Bar (horizontal)
- **Pane grid:** 9 × 4, each pane holds one bar, and each column of panes shares one horizontal axis

```
                    Central   East   South   West
Consumer  Furniture  ▇▇       ▇▇▇    ▇       ▇▇
          Office     ▇        ▇▇     ▇       ▇
          …
```

### Ex 8. Stacked bar via Color (Marks card adds LOD, not panes)

- **Shelves:** Columns `Category` · Rows `SUM(Sales)` · Color `Segment`
- **Algebra:** `x = Category`, `y = Sales`. The grid is the same as Ex 1 (1 × 3).
- **SQL:** `SELECT category, segment, SUM(sales) FROM orders GROUP BY category, segment`
- **Mark:** Bar. Three marks per pane, **stacked** because stacking is on by default for bars **[unverified: the default is "Automatic" stacking, on for bar and area]**.
- **Pane grid:** 1 × 3, each bar split into 3 colored segments

```
        Furniture | Office | Tech
Sales ┃  ▓▒░     |  ▓▒░   |  ▓▓▒▒░
```

### Ex 9. Filters, measure filter and Pages

- **Shelves:** Columns `MONTH(Order Date)` (discrete) · Rows `SUM(Sales)` · Filters `Region = 'West'`, `SUM(Sales) >= 1000` · Pages `YEAR(Order Date)`
- **Algebra:** `x = Month` (12 tuples), `y = Sales`. Pages adds a hidden partition `p = Year`.
- **SQL:**
  ```sql
  SELECT EXTRACT(YEAR FROM order_date) AS yr, EXTRACT(MONTH FROM order_date) AS mo, SUM(sales)
  FROM orders
  WHERE region = 'West'
  GROUP BY yr, mo
  HAVING SUM(sales) >= 1000
  ```
- **Mark:** discrete date × Q → Bar **[unverified: a discrete date part might pick Line; Tableau's rule mentions "date field", not continuous date]**
- **Pane grid:** 1 × 12 per page. The player steps through years. Months failing `HAVING` disappear from that page.

### Ex 10. Heat map (O × O with Q on Color)

- **Shelves:** Rows `Sub-Category` · Columns `Region` · Color `SUM(Profit)` · Mark Square
- **Algebra:** `y = SubCategory` (17), `x = Region` (4), no axes
- **SQL:** `SELECT sub_category, region, SUM(profit) FROM orders GROUP BY sub_category, region`
- **Mark:** O × O with Q color → Square
- **Pane grid:** 17 × 4 cells, each filled with a diverging color

```
            C   E   S   W
Bookcases   ░   ▓   ░   ▒
Chairs      ▒   ▓   ▒   ▓
…
```

### Ex 11. Dual axis (layering, z)

- **Shelves:** Columns `MONTH(Order Date)` (continuous) · Rows `SUM(Sales)`, `SUM(Profit)` → _Dual Axis_
- **Algebra:** `x = Month`. The Polaris layer expression is `z = Sales + Profit`, two layers in **one** pane rather than two rows (compare Ex 5).
- **SQL:** same single query as Ex 5
- **Marks:** per layer. Each measure gets its own Marks card tab (for example Sales = Bar, Profit = Line).
- **Pane grid:** 1 × 1, left axis Sales, right axis Profit

```
Sales ┃ ▇ ▇▇ ▇ ▇▇╱‾╲ ┃ Profit
      ┗━━━━━━━━━━━━━━┛
```

### Ex 12. Histogram (binned measure becomes an ordinal dimension)

- **Shelves:** Columns `Sales (bin)` (bin size 100, discrete) · Rows `CNT(Sales)`
- **Algebra:** `x = SalesBin` (O, one tuple per bin with data); `y = Count`
- **SQL:** `SELECT FLOOR(sales / 100) * 100 AS sales_bin, COUNT(sales) FROM orders GROUP BY sales_bin`
- **Mark:** Bar
- **Pane grid:** 1 × number of bins, each bar touching the next

### Ex 13. Measure Names / Measure Values (concatenation as a dimension)

- **Shelves:** Rows `Region` · Columns `Measure Names` · Label `Measure Values` · Filter `Measure Names ∈ {Sales, Profit, Quantity}`
- **Algebra:** `Measure Names` is a synthetic ordinal field whose members are the selected measures. `x = MeasureNames` (3 tuples).
- **SQL:** `SELECT region, SUM(sales), SUM(profit), SUM(quantity) FROM orders GROUP BY region`, then **unpivot** client side into `(region, measure_name, measure_value)`
- **Mark:** Text
- **Pane grid:** 4 × 3 crosstab

---

## 6. Show Me rules

Show Me looks at the currently selected fields (counted as dimensions, measures, date fields and geographic fields) and enables each chart type whose minimum requirement is met. Among the enabled types it highlights one "best" choice. The approach comes from Mackinlay, Hanrahan and Stolte, _Show Me: Automatic Presentation for Visual Analysis_ (InfoVis 2007), which extends APT-style rules to the VizQL algebra.

Requirements are shown in the Show Me panel when you hover over a type. Rows marked **[unverified]** come from memory of those hover texts or from secondary sources.
D = dimension, M = measure, Date = date field, Geo = geographic dimension.

| #   | Chart                | Fields required     | Resulting shelf layout                                            | Status                              |
| --- | -------------------- | ------------------- | ----------------------------------------------------------------- | ----------------------------------- |
| 1   | Text table           | 1+ D, 1+ M          | D on Rows (and Columns), M on Label                               | [unverified]                        |
| 2   | Heat map             | 1+ D, 1–2 M         | D on Rows/Columns, M1 on Color, M2 on Size, mark Square           | confirmed (secondary)               |
| 3   | Highlight table      | 1+ D, 1 M           | D on Rows/Columns, M on Color and Label, mark Square              | [unverified]                        |
| 4   | Symbol map           | 1+ Geo, 0+ D, 0–2 M | Lat/Long on Rows/Columns, M on Size/Color, mark Circle            | [unverified] (sources differ)       |
| 5   | Filled map           | 1 Geo, 0+ D, 0–1 M  | Lat/Long, Geo on Detail, M on Color, mark Map                     | [unverified]                        |
| 6   | Pie                  | 1+ D, 1–2 M         | D on Color, M on Angle (M2 on Size)                               | confirmed (secondary)               |
| 7   | Horizontal bars      | 0+ D, 1+ M          | D on Rows, M on Columns                                           | [unverified]                        |
| 8   | Stacked bars         | 1+ D, 1+ M          | D1 on Rows, D2 on Color, M on Columns                             | [unverified]                        |
| 9   | Side-by-side bars    | 1+ D, 1+ M          | D1 / D2 on Columns, D2 on Color, M on Rows                        | [unverified]                        |
| 10  | Treemap              | 1+ D, 1–2 M         | D on Detail/Label, M1 on Size, M2 on Color, mark Square           | [unverified]                        |
| 11  | Circle view          | 1+ D, 1+ M          | D on Rows, M on Columns, mark Circle                              | [unverified]                        |
| 12  | Side-by-side circles | 1+ D, 1+ M          | D1 / D2 on Rows, M on Columns, mark Circle                        | [unverified]                        |
| 13  | Lines (continuous)   | 1 Date, 0+ D, 1+ M  | Continuous date on Columns, M on Rows, D on Color                 | [unverified]                        |
| 14  | Lines (discrete)     | 1 Date, 0+ D, 1+ M  | Discrete date parts on Columns, M on Rows                         | confirmed (secondary)               |
| 15  | Dual lines           | 1 Date, 0+ D, 2 M   | Date on Columns, M1 + M2 dual axis, Line                          | [unverified]                        |
| 16  | Area (continuous)    | 1 Date, 0+ D, 1+ M  | as 13, mark Area                                                  | [unverified]                        |
| 17  | Area (discrete)      | 1 Date, 0+ D, 1+ M  | as 14, mark Area                                                  | [unverified]                        |
| 18  | Dual combination     | 1 Date, 0+ D, 2 M   | Date on Columns, M1 Bar + M2 Line, dual axis                      | [unverified]                        |
| 19  | Scatter plot         | 0+ D, 2–4 M         | M1 on Columns, M2 on Rows, D on Detail, M3/M4 on Color/Size       | confirmed (secondary)               |
| 20  | Histogram            | 1 M                 | M becomes a bin dimension on Columns, `CNT(M)` on Rows            | [unverified]                        |
| 21  | Box-and-whisker      | 0+ D, 1+ M          | D on Columns/Detail, M on Rows, Circle + box reference band       | [unverified]                        |
| 22  | Gantt                | 1 Date, 1+ D, 0–2 M | Date on Columns, D on Rows, M1 on Size (duration), mark Gantt Bar | [unverified] (sources say 0–2 or 2) |
| 23  | Bullet graph         | 0+ D, 2 M           | D on Rows, M1 on Columns (bar), M2 as reference line              | [unverified]                        |
| 24  | Packed bubbles       | 1+ D, 1–2 M         | D on Detail/Label, M1 on Size, M2 on Color, mark Circle           | [unverified]                        |

### "Best" pick (orange border) heuristics **[unverified: our reading of Mackinlay 2007; Tableau doesn't publish the ranking]**

| Selected fields    | Highlighted suggestion                           |
| ------------------ | ------------------------------------------------ |
| 1 D + 1 M          | Horizontal bars                                  |
| 1 Date + 1 M (± D) | Lines (continuous)                               |
| 0 D + 2 M          | Scatter plot                                     |
| 1 Geo (± M)        | Symbol map                                       |
| 2+ D + 1 M         | Text table or side-by-side bars **[unverified]** |
| 1 M only           | Horizontal bars (a single bar) **[unverified]**  |
| D only             | Text table                                       |

Proposed implementation for #17: Show Me is a **pure function** `(selectedFields) → [{chart, enabled, score}]`. Each chart has `requires: {dims:[min,max], measures:[min,max], dates:[min,max], geo:[min,max]}` and a `layout(fields) → shelfState` builder. The highest score among enabled charts is the default.

---

## 7. Implications for the spec (#10, #17)

Proposals only. `src/spec` is owned elsewhere.

- Store shelves as **ordered lists of pills**, not as algebra. Derive the algebra (Section 4 rules) in one function so nest, cross and concat inference has a single home.
- A pill needs: `field`, `role: dimension | measure`, `type: discrete | continuous`, `aggregation?`, `datePart? | dateTrunc?`, `bin?`.
- The Marks card is **per layer**: `{markType: 'auto' | …, encodings: {color?, size?, label?, detail[], tooltip[], shape?, path?, angle?}}`. Dual axis means 2 layers.
- The query planner input is `LOD ∪ measures ∪ filters`. Its output is one SQL statement per layer. The pane builder takes rows plus the evaluated `x`/`y` and returns the grid.

## Open questions / to verify

1. The exact automatic-mark rules for Text, Square and Map in the current Tableau help (table in Section 3).
2. Whether Tableau's implicit shelf operator is truly nest (data-driven) by default, and how _Show Empty Rows/Columns_ fills gaps.
3. The full Show Me requirement strings. Capture all 24 hover texts from a real install.
4. The precise filter order of operations (Top N against FIXED).

## Sources

- C. Stolte, D. Tang, P. Hanrahan. _Polaris: A System for Query, Analysis and Visualization of Multidimensional Relational Databases._ IEEE TVCG 8(1), 2002.
- J. Mackinlay, P. Hanrahan, C. Stolte. _Show Me: Automatic Presentation for Visual Analysis._ IEEE TVCG 13(6), 2007.
- US patent 7,089,266 and family, _Computer systems and methods for the query and visualization of multidimensional databases_ (operator definitions and precedence): https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/7089266
- Tableau help, _Use Show Me to Start a View_: https://help.tableau.com/current/pro/desktop/en-us/buildauto_showme.htm
- Tableau help, _Change the Type of Mark in the View_: https://help.tableau.com/current/pro/desktop/en-us/viewparts_marks_marktypes.htm
- Tableau help, _Choose the Right Chart Type for Your Data_: https://help.tableau.com/current/pro/desktop/en-us/what_chart_example.htm
