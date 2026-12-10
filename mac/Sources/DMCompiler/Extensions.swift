import DMSpec

// Extension points: one function per stage that later issues own (port of
// src/compiler/extensions.ts). `compile` calls them in chain order, after it has filled the marks
// stage. A stage that isn't built yet reports the sheet features it would need, so a view that
// depends on them shows an error instead of quietly wrong numbers. The issue that owns a stage
// replaces the body of its function and nothing else.
//
//   hook                  step              owner
//   addDataSourceFilters  2 dsf             #93
//   addSheetFilters       3, 5, 7           #93 (context, dimension and measure filters)
//   addFixedStage         4 fixed           #93 (Top N, conditions), #107 (FIXED), #108 (sets)
//   addRowCalcs           rows              #98 (row-level calcs), #107 (joined FIXED results)
//   addViewLod            6 viewLod         #107 (INCLUDE and EXCLUDE)
//   addSorts              6 viewLod         #93 (sort by a field)
//   addTableCalcs         8 post            #106
//   addTotals             8 post            #109
//   addTableCalcFilters   9 post            #93
//   addSetCtes            4 fixed           #108

/// Everything a stage can read and change
struct StageContext {
    var sheet: Sheet
    var dataSource: DataSource
    var parameters: [Parameter]
    var options: CompileOptions
    var stages: QueryStages
    var columns: [QueryColumn]
    var post: [PostStep]
    /// Header levels sorted by a field (Sorting.swift)
    var sorts: [SortRequest]
    var report: Report
}

typealias StageHook = @Sendable (inout StageContext) -> Void

/// Step 2: data source filters → dsf (Filters/Place.swift)
func addDataSourceFilters(_ context: inout StageContext) {
    placeDataSourceFilters(&context)
}

/// Step 3: context filters → ctx
/// Step 5: dimension filters → dimf
/// Step 7: measure filters → HAVING on marks
/// One function for all sheet filters, because each filter is placed by its stage.
func addSheetFilters(_ context: inout StageContext) {
    placeSheetFilters(&context)
}

/// Step 4: FIXED LODs (#107), computed sets (#108), Top N and conditions → CTEs over ctx.
/// Calc fields and sets are reported where their fields are read (Columns.swift).
func addFixedStage(_ context: inout StageContext) {
    placeMemberFilters(&context)
}

/// Row-level calcs (#98) and joined FIXED results (#107) → rows
func addRowCalcs(_ context: inout StageContext) {}

/// Step 6: INCLUDE / EXCLUDE LODs (#107) → CTEs over dimf, looked up into the marks
func addViewLod(_ context: inout StageContext) {}

// Sort by field: `addSorts` in Filters/Sorting.swift builds CTEs over dimf, looked up into the marks

/// Step 8: table calcs (#106) → post steps on the marks, plus TOTAL() joins after marks
func addTableCalcs(_ context: inout StageContext) {
    let report = context.report
    for shelf in ShelfName.allCases {
        for (index, pill) in context.sheet.pills(on: shelf).enumerated() where pill.tableCalc != nil
        {
            report.error(
                path(.key(shelf.rawValue), .index(index)),
                "Table calculations are not supported yet")
        }
    }
    for (layerIndex, layer) in context.sheet.layers.enumerated() {
        for located in sheetPills(context.sheet) {
            guard case .marks(let layerId, let encoding, let index) = located.location,
                layerId == layer.id, located.pill.tableCalc != nil
            else { continue }
            report.error(
                path("layers", .index(layerIndex), "encodings", .key(encoding.name), .index(index)),
                "Table calculations are not supported yet")
        }
    }
}

/// Step 8: grand totals and subtotals, from a separate totals query (architecture.md §7.5).
/// Leaving them out doesn't change any mark, so it's a warning (#109).
func addTotals(_ context: inout StageContext) {
    let totals = context.sheet.totals
    if totals.rowGrandTotals || totals.columnGrandTotals {
        context.report.warning(path("totals"), "Grand totals are not drawn yet")
    }
    for shelf in [ShelfName.columns, .rows] {
        for (index, pill) in context.sheet.pills(on: shelf).enumerated()
        where pill.subtotals == true {
            context.report.warning(
                path(.key(shelf.rawValue), .index(index)), "Subtotals are not drawn yet")
        }
    }
}

/// Step 9: table calc filters → post steps that hide marks, after the table calcs
func addTableCalcFilters(_ context: inout StageContext) {
    placeTableCalcFilters(&context)
}

/// Step 4: computed sets (#108). Runs last, so it sees every stage that reads a set.
func addSetCtes(_ context: inout StageContext) {}

/// The stages in chain order. `compile` runs every one of them.
let stageExtensions: [(name: String, run: StageHook)] = [
    ("addDataSourceFilters", addDataSourceFilters),
    ("addSheetFilters", addSheetFilters),
    ("addFixedStage", addFixedStage),
    ("addRowCalcs", addRowCalcs),
    ("addViewLod", addViewLod),
    ("addSorts", addSorts),
    ("addTableCalcs", addTableCalcs),
    ("addTotals", addTotals),
    ("addTableCalcFilters", addTableCalcFilters),
    ("addSetCtes", addSetCtes),
]
