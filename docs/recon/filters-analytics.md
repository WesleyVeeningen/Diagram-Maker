# Recon: filters, order of operations and the analytics pane

Research for [#5](https://github.com/WesleyVeeningen/Diagram-Maker/issues/5) (tracking: #1). It records how Tableau evaluates filters, calculations and analytics objects, so the worksheet engine (#10) and the analytics features (#21) can copy the behaviour.

Sources are Tableau's public help pages ("Tableau's Order of Operations", "Filter Data from Your Views", "Analytics pane", "How Forecasting Works", "Find Clusters in Data") as remembered at the time of writing. Anything I could not pin down is marked **[unverified]**. Check those against a live Tableau instance before building on them.

---

## 1. Order of operations

### 1.1 Numbered list

Each step only sees the rows or marks that survive the steps above it.

1. **Extract filters.** Remove rows when the extract is built. Rows that are filtered out are not in the extract at all. Changing the filter needs an extract refresh.
2. **Data source filters.** Applied to every query sent to the data source, for every sheet that uses it. Users of the workbook can't see or change them from a sheet.
3. **Context filters.** Dimension filters the author has promoted to context (grey pill). Everything below this point is computed inside the context. Tableau runs them as a temporary table or subquery.
4. **Sets, conditional filters, Top N filters and FIXED LOD expressions.**
   - Top N / Bottom N and "by formula" conditions on a dimension filter.
   - Computed sets (top-N and condition sets).
   - `{FIXED ...}` level of detail expressions.
   - **[unverified]** The order _inside_ this step (e.g. whether a Top N filter can see a FIXED result that was itself filtered) is not documented. Treat them as evaluated against the same input: the output of step 3.
5. **Dimension filters.** The "General" tab of a filter on a discrete dimension: picked list, wildcard match, relative date, date range on a dimension. Also action filters and filters on sets used as filters.
6. **Data blending, INCLUDE and EXCLUDE LOD expressions.** Secondary data sources are aggregated at the linking fields and joined in. `{INCLUDE ...}` and `{EXCLUDE ...}` are computed here, so they _do_ respect dimension filters.
   - **[unverified]** Whether blending happens strictly before INCLUDE/EXCLUDE or in parallel. The help diagram places them in one box.
7. **Measure filters.** Filters on an aggregated measure (`SUM(Sales) >= 1000`), applied in the `HAVING` clause at the level of detail of the view.
8. **Forecasts, table calculations, clusters and totals.** All work on the aggregated result set (the marks), not on rows.
   - Table calculations: running total, percent of total, rank, `LOOKUP`, `WINDOW_*`, `INDEX`, etc.
   - Grand totals and subtotals.
   - Forecasts.
   - Clusters. **[unverified]** The help diagram lists clustering in this step; exact ordering relative to table calcs isn't documented.
9. **Table calculation filters.** A filter on a table calculation field. It _hides_ marks after every table calc is computed. Running totals, ranks and percent-of-total values are not recomputed.
10. **Trend lines and reference lines.** Drawn last, from the marks that are still in the view.

Side notes:

- **Hide** (right click a header → Hide) is not a filter at all. It is applied after step 10 and only changes what is drawn. **[unverified]** Whether hidden marks are still counted by reference lines.
- **Filter cards** set to "Only relevant values" read their domain from the context and the other filters. This is a UI choice, not a step in the pipeline.
- Dimension filters on a field that is also on the view become part of the query's `WHERE` clause. Measure filters become `HAVING`. Table calc filters never reach the database.

### 1.2 Diagram

```mermaid
flowchart TD
    A["1 · Extract filters<br/><small>rows left out of the extract</small>"]
    B["2 · Data source filters<br/><small>every sheet on this source</small>"]
    C["3 · Context filters<br/><small>temp table / subquery</small>"]
    D["4 · Sets · conditional & Top N filters · FIXED LOD"]
    E["5 · Dimension filters<br/><small>list, wildcard, relative date, actions</small>"]
    F["6 · Data blending · INCLUDE / EXCLUDE LOD"]
    G["7 · Measure filters<br/><small>HAVING on aggregates</small>"]
    H["8 · Table calcs · totals · forecasts · clusters"]
    I["9 · Table calculation filters<br/><small>hide marks, no recompute</small>"]
    J["10 · Trend lines · reference lines"]

    A --> B --> C --> D --> E --> F --> G --> H --> I --> J

    subgraph Rows["Row level (database query)"]
        A
        B
        C
        D
        E
        F
        G
    end
    subgraph Marks["Mark level (after aggregation)"]
        H
        I
        J
    end
```

Plain-text version for places that don't render Mermaid:

```
 rows ─┬─ 1 Extract filters
       ├─ 2 Data source filters
       ├─ 3 Context filters
       ├─ 4 Sets / Conditional + Top N / FIXED LOD
       ├─ 5 Dimension filters
       ├─ 6 Data blending / INCLUDE + EXCLUDE LOD
       └─ 7 Measure filters            (HAVING)
 ────────── aggregate to view LOD ──────────
 marks ┬─ 8 Table calcs / Totals / Forecast / Clusters
       ├─ 9 Table calc filters         (hide only)
       └─ 10 Trend + reference lines
```

---

## 2. Examples where the order changes the answer

Data for all examples: a Superstore-style table with `Region`, `Category`, `Customer`, `Order Date`, `Sales`, `Profit`.

### 2.1 Top N runs before a dimension filter

View: `Customer` on Rows, `SUM(Sales)`. Filter A: `Customer` Top 10 by `SUM(Sales)`. Filter B: `Region = East`.

- Top N (step 4) picks the 10 biggest customers _across all regions_.
- The Region filter (step 5) then removes the ones not in East.
- Result: maybe 3 rows, not the 10 biggest East customers.

Fix: add `Region` to context. It moves to step 3, the Top 10 is computed inside East, and you get 10 rows.

### 2.2 FIXED ignores dimension filters, INCLUDE/EXCLUDE don't

Calculated field `Region Sales = {FIXED [Region] : SUM([Sales])}`. Dimension filter `Category = Furniture`.

- `Region Sales` is computed at step 4, before the Category filter. It still shows total sales for each region across all categories.
- The same field written as `{EXCLUDE [Category] : SUM([Sales])}` is computed at step 6 and only sums Furniture.

Fix if you want FIXED to respect the filter: put `Category` in context.

### 2.3 Percent of total: dimension filter vs table calc filter

View: `Category` on Rows, `SUM(Sales)` as a quick table calc "Percent of Total".

- Dimension filter excluding Technology (step 5): Technology rows never reach step 8. The two remaining categories add up to 100%.
- Table calc filter on `LOOKUP(ATTR([Category]), 0)` excluding Technology (step 9): percent of total was already computed with Technology included. The two remaining rows add up to about 64%.

This is the standard trick to "filter without changing the denominator".

### 2.4 Running total and a date filter

View: `MONTH(Order Date)` on Columns, running `SUM(Sales)`. Goal: show only the last 6 months but keep the year-to-date total.

- Relative date filter "last 6 months" (step 5): the running sum restarts at the first visible month.
- Table calc filter on `LAST() <= 5` (step 9): running total is computed over the full year, then early months are hidden. The first visible value already includes the earlier months.

### 2.5 Measure filter and grand totals

View: `Customer` on Rows, `SUM(Sales)`, grand total on. Measure filter `SUM(Profit) > 0`.

- The measure filter (step 7) removes loss-making customers before totals (step 8).
- The grand total is the sum of the profitable customers only, not the overall sales figure.

Compare: a table calc filter that hides the same rows (step 9) leaves the grand total at the full value. **[unverified]** Whether grand totals recompute after a table calc filter. I believe they do not, because totals are listed in step 8.

### 2.6 Reference line average and hidden marks

View: bar per `Customer`, reference line "Average of SUM(Sales)", scope Table.

- Measure filter (step 7) or dimension filter (step 5) removes customers: the average is over the remaining bars.
- Table calc filter (step 9): the average line is drawn at step 10, so it also uses only the remaining bars. **[unverified]** I've seen this reported both ways; needs a test.

### 2.7 Data source filter vs extract filter

Both remove rows for every sheet. The difference is timing:

- Extract filter: the rows are gone from the file. Removing the filter later does nothing until you refresh the extract.
- Data source filter on top of an extract: rows are in the file, filtered at query time. Removing the filter brings them back immediately.

---

## 3. Filter types in detail

| Filter              | Where set                                                       | Step                   | Notes                                                                                                                        |
| ------------------- | --------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Extract             | Extract dialog → Add filter                                     | 1                      | Can also limit to Top N rows or a sample. Also "aggregate data for visible dimensions" and "hide unused fields".             |
| Data source         | Data source page → Filters                                      | 2                      | Same UI as a dimension or measure filter. Applies to every sheet on the source.                                              |
| Context             | Right click pill → Add to Context                               | 3                      | Any dimension filter can be promoted. Pill turns grey and sorts to the top of the Filters shelf.                             |
| Top N / conditional | Dimension filter → Top / Condition tab                          | 4                      | Top: Top or Bottom N, by field + aggregation, N can be a parameter. Condition: by field (`SUM(Sales) > 1000`) or by formula. |
| Dimension (general) | Dimension filter → General tab                                  | 5                      | Select from list / custom value list / use all. "Exclude" toggle inverts it.                                                 |
| Wildcard            | Dimension filter → Wildcard tab                                 | 5                      | See 3.1.                                                                                                                     |
| Relative date       | Date filter → Relative dates                                    | 5                      | See 3.2.                                                                                                                     |
| Date range          | Date filter → Range of dates / Starting / Ending                | 5                      | Continuous date. Inclusive on both ends.                                                                                     |
| Measure             | Drag a measure to Filters                                       | 7                      | Pick aggregation first (Sum, Avg, …, or "All values" for row level, which is then a step 5 row filter **[unverified]**).     |
| Range               | Measure filter → Range of values / At least / At most / Special | 7 (or 5 for row level) | See 3.3.                                                                                                                     |
| Table calc          | Drag a table calc field to Filters                              | 9                      | Hides marks only.                                                                                                            |
| Action              | Dashboard filter actions                                        | 5                      | Behaves as a dimension filter on the target sheet.                                                                           |

### 3.1 Wildcard

- Match modes: **Contains**, **Starts with**, **Ends with**, **Exactly matches**.
- Case-insensitive. **[unverified]** Behaviour is passed to the data source, so some databases may behave case-sensitive.
- "Exclude" toggle inverts the match.
- An empty pattern matches all values.
- Shown to users as a wildcard text filter card.

### 3.2 Relative date

- Unit: years, quarters, months, weeks, days (also hours/minutes/seconds on datetime **[unverified]**).
- Options per unit: **Previous**, **This**, **Next**, **Last N**, **Next N**, **To date** (e.g. year to date).
- Anchor: defaults to today; can be set to a fixed date or a parameter.
- Option to include null dates.
- Weeks start on the data source's week start setting.
- Evaluated each time the query runs, so the view changes as the day changes.

### 3.3 Range filters (measures and continuous dates)

- **Range of values**: min and max, inclusive.
- **At least** / **At most**: one bound open.
- **Special**: Null values / Non-null values / All values.
- "Include null values" checkbox on range modes.
- Default bounds come from the data. Filter card setting "All values in database / Only relevant values / All values in context" changes the slider's domain.
- Filter card types: slider (range, at least, at most), and for dates also "relative to now" and "browse periods".

### 3.4 Filter card behaviour (UI, for reference)

- Card modes: single value (list, dropdown, slider), multiple values (list, dropdown, custom list), wildcard match, range.
- "Show All value", "Show Apply button", "Show search", "Include/Exclude" toggle.
- Cascading: "Only relevant values" narrows each card to values compatible with other filters.
- Apply to worksheets: only this sheet / selected sheets / all using related data sources / all using this data source.

---

## 4. Analytics pane

The pane is a drag-and-drop palette in three groups. Each item drops onto a target: **Table**, **Pane** or **Cell** (and for some, a specific measure).

### 4.1 Summarize

| Item                  | What it adds                                                               |
| --------------------- | -------------------------------------------------------------------------- |
| Constant Line         | Reference line at a fixed value.                                           |
| Average Line          | Reference line at the average of the measure.                              |
| Median with Quartiles | Median line plus a distribution band from Q1 to Q3.                        |
| Box Plot              | Box (Q1–Q3), median line, whiskers.                                        |
| Totals                | Grand totals / subtotals / column / row totals, same as the Analysis menu. |

### 4.2 Model

| Item                | What it adds                                   |
| ------------------- | ---------------------------------------------- |
| Average with 95% CI | Average line with a confidence band.           |
| Median with 95% CI  | Median line with a confidence band.            |
| Trend Line          | Fitted model (see 4.5).                        |
| Forecast            | Projected values (see 4.7).                    |
| Cluster             | k-means groups as a color dimension (see 4.8). |

### 4.3 Custom

Reference Line, Reference Band, Distribution Band, Box Plot. All open the same edit dialog.

### 4.4 Reference lines, bands and distributions

Common settings:

- **Scope**: entire table, per pane, per cell.
- **Value**: a measure (or parameter or constant) plus aggregation: Total, Sum, Constant, Minimum, Maximum, Average, Median. **[unverified]** Mode, Percentile on reference lines.
- **Label**: None, Value, Computation, Custom (text with `<Value>`, `<Computation>` tokens).
- **Tooltip**: automatic, none, custom.
- **Formatting**: line style, width, color; fill above/below.
- **Recalculated line for highlighted or selected data points** (newer versions **[unverified]** version).

Reference **band**: shades between two values ("Band From" and "Band To"), each picked like a reference line value.

**Distribution band**: shades one or more regions computed from the data:

- Percentages (e.g. 60%, 80% of average).
- Percentiles (e.g. 25, 75).
- Quantiles (3 to 10 tiles).
- Standard deviation (±N, sample or population).
- Option "symmetric" fill.

**Box plot**: whiskers extend to the data within 1.5 × IQR, or to the max extent of the data. Options to hide underlying marks except outliers.

### 4.5 Trend lines

- Models: **Linear**, **Logarithmic**, **Exponential**, **Power**, **Polynomial** (degree 2 to 8).
- Needs a continuous measure on one axis and a continuous measure or date on the other.
- Log, exponential and power models drop non-positive values. **[unverified]** whether this is silent or shows a warning.
- Options: "Allow a trend line per color", "Show confidence bands", "Force y-intercept to zero", "Show recalculated line for highlighted or selected data points".
- Stats on hover: equation, R², p-value. "Describe Trend Model" shows an ANOVA table (model DF, residual DF, SSE, MSE, F, p-value) and per-line coefficients.
- Fitted on the marks in the view, after table calc filters (step 10).
- Trend lines per pane: one model per pane and per color if that option is on.

### 4.6 Totals

- Grand totals (rows, columns) and subtotals (per dimension level).
- Placement: top/bottom, left/right.
- **Total using**: Automatic (default), Sum, Average, Minimum, Maximum. **[unverified]** Count / Median.
- **Automatic** re-aggregates the underlying rows at the coarser level. So an `AVG(Sales)` total is the average of all rows, not the average of the averages shown. This is sometimes called a "two-pass" total when the other options are used.
- Totals on a table calc: the table calc is computed for the total row using its own partition. **[unverified]** exact rules.
- Totals are computed at step 8, so measure filters already apply (see 2.5).

### 4.7 Forecasting

- Method: exponential smoothing (ETS family), with trend and season components each None, Additive or Multiplicative.
- **Automatic** model selection picks the best fit by AIC **[unverified]**. "Automatic without seasonality" and "Custom" are the other modes.
- Needs a date (or integer sequence) on one axis and a measure. Can't be used together with some table calcs, or with blended data on certain fields. **[unverified]** full list.
- Options: forecast length (automatic, exactly N, until a date), source data aggregation (e.g. aggregate to months), "Ignore last N periods" (drop an incomplete period), fill missing values with zeros.
- Prediction intervals: 90%, 95% (default), 99%, or off.
- Season length is taken from the date level (12 for months, 4 for quarters, etc.). Needs at least two full seasons to model seasonality. **[unverified]** minimum data points (I recall 5 for any forecast).
- "Describe Forecast" shows model type, quality metrics (RMSE, MAE, MASE, MAPE, AIC) and smoothing coefficients.
- Forecast values are drawn in a lighter shade and can be shown as estimate / upper / lower in tooltips.

### 4.8 Clustering

- Algorithm: k-means (Lloyd's algorithm). Seeding is deterministic so results are repeatable. **[unverified]** seeding method.
- Number of clusters: Automatic (picks k using the Calinski–Harabasz index, up to 25 **[unverified]** limit) or a fixed number.
- Variables: measures in the view by default; you can add or remove. Variables are normalized (min-max scaling) before clustering.
- Result is a `Clusters` dimension on Color. It can be saved as a group to reuse on other sheets.
- Inputs are aggregated marks, so it runs after measure filters (step 8).
- Can't cluster on table calculations, blended fields or with parameters in the variables **[unverified]**.
- "Describe Clusters" shows centroids, number of items per cluster, ANOVA per variable (F-statistic, p-value), and between/within-group sum of squares.

---

## 5. Implications for Diagram-Maker

Notes for the engine and spec work, not decisions:

- Model the pipeline as an ordered list of stages with a typed filter in each stage. Each filter declares its stage (`extract | dataSource | context | topN | dimension | measure | tableCalc`), so the UI "Add to context" action is a stage change, not a different object.
- FIXED, INCLUDE and EXCLUDE need to be tagged with their stage too. A FIXED expression that should respect a filter needs that filter in context, same as Tableau.
- Keep row-level stages (1–7) separate from mark-level stages (8–10). Table calcs, totals, forecasts and clusters all take the aggregated marks as input.
- Table calc filters must never trigger a recompute of stage 8. They only mask marks.
- Reference lines and trend lines read the masked marks from stage 9.
- The examples in section 2 are good acceptance tests: each one has a clear expected row count or value.

## 6. Open questions to verify in Tableau

Collected from the **[unverified]** markers above:

1. Order inside step 4 (Top N vs sets vs FIXED).
2. Blending vs INCLUDE/EXCLUDE inside step 6.
3. Whether totals recompute after a table calc filter.
4. Whether reference lines use marks hidden by a table calc filter, and by Hide.
5. Forecast minimum data points and incompatible features.
6. Cluster k limit, seeding method and unsupported inputs.
7. Totals "Total using" full option list and table calc total rules.
8. Wildcard case sensitivity on different databases.
