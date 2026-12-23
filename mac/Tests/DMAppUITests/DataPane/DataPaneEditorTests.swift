import DMCalc
import DMCore
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// A fake session on the sample workbook (orders, the Geography hierarchy, Profit Ratio, Top N)
/// with an undo manager that records one step per dispatch
@MainActor
func dataPaneSession() -> (FakeSession, DataPaneEditor, UndoManager) {
    let undo = UndoManager()
    undo.groupsByEvent = false
    let session = FakeSession(workbook: SampleWorkbook.workbook, undoManager: undo)
    return (session, DataPaneEditor(session: session), undo)
}

/// Runs `body` inside one undo group, the way one event does in the app
@MainActor
func inEvent<T>(_ undo: UndoManager, _ body: () -> T) -> T {
    undo.beginUndoGrouping()
    defer { undo.endUndoGrouping() }
    return body()
}

/// How many steps Undo can take back
@MainActor
func undoDepth(_ undo: UndoManager) -> Int {
    var depth = 0
    while undo.canUndo {
        undo.undo()
        depth += 1
    }
    for _ in 0..<depth { undo.redo() }
    return depth
}

@MainActor
private func orders(_ session: FakeSession) throws -> DataSource {
    try #require(findDataSource(session.workbook, "orders"))
}

@MainActor @Suite struct DataPaneDraftTests {
    // MARK: Bins

    @Test func `a bin draft suggests a size from the range and creates the field in one step`()
        throws
    {
        let (session, editor, undo) = dataPaneSession()
        editor.createBins(of: "sales", in: "orders")
        guard case .bin(var draft)? = editor.dialog else {
            Issue.record("no bins dialog")
            return
        }
        #expect(draft.name == "Sales (bin)")
        #expect(draft.problem == "The size must be a number above 0", "no range read yet")
        draft.range = FieldRange(min: 0.4, max: 22_638, count: 9994)
        #expect(draft.shownSize == jsString(suggestBinSize(min: 0.4, max: 22_638, count: 9994)))
        #expect(draft.problem == nil)
        draft.sizeText = "-2"
        #expect(draft.problem == "The size must be a number above 0")
        draft.sizeText = "500"
        editor.dialog = .bin(draft)

        #expect(inEvent(undo) { editor.commit() })
        #expect(editor.dialog == nil)
        let bin = try #require(try orders(session).fields.first { $0.name == "Sales (bin)" })
        guard case .bin(let field) = bin else { throw Failure("not a bin") }
        #expect(field.of == "sales")
        #expect(field.size == .value(500))
        #expect(bin.role == .dimension && bin.kind == .discrete)
        #expect(undoDepth(undo) == 1)
        #expect(undo.undoActionName == "Create Sales (bin)")
    }

    @Test func `a bin size can come from a numeric parameter`() throws {
        let (session, editor, _) = dataPaneSession()
        editor.createBins(of: "quantity", in: "orders")
        guard case .bin(var draft)? = editor.dialog else { throw Failure("no dialog") }
        #expect(draft.numeric.map(\.id) == ["top_n"])
        draft.fromParameter = true
        editor.dialog = .bin(draft)
        #expect(editor.commit())
        let bin = try #require(try orders(session).fields.last)
        guard case .bin(let field) = bin else { throw Failure("not a bin") }
        #expect(field.size == .parameter(ParameterRef(parameter: "top_n")))
    }

    @Test func `editing a bin replaces it in place and keeps its id`() throws {
        let (session, editor, undo) = dataPaneSession()
        editor.createBins(of: "sales", in: "orders")
        guard case .bin(var draft)? = editor.dialog else { throw Failure("no dialog") }
        draft.sizeText = "100"
        editor.dialog = .bin(draft)
        _ = inEvent(undo) { editor.commit() }
        let id = try #require(try orders(session).fields.last?.id)

        editor.edit(id, in: "orders")
        guard case .bin(var edited)? = editor.dialog else { throw Failure("no edit dialog") }
        #expect(edited.shownSize == "100")
        #expect(edited.title == "Edit Sales (bin)")
        edited.sizeText = "250"
        edited.name = "Sales bands"
        editor.dialog = .bin(edited)
        _ = inEvent(undo) { editor.commit() }
        let after = try #require(findField(try orders(session), id))
        #expect(after.name == "Sales bands")
        guard case .bin(let field) = after else { throw Failure("not a bin") }
        #expect(field.size == .value(250))
        #expect(undoDepth(undo) == 2)
        #expect(undo.undoActionName == "Edit Sales bands")
    }

    @Test func `a name that is taken is refused before Save`() throws {
        let (_, editor, _) = dataPaneSession()
        editor.createGroup(of: "region", in: "orders")
        guard case .group(var draft)? = editor.dialog else { throw Failure("no dialog") }
        draft.name = "Region"
        draft.members = .ready(["Central", "East"])
        draft.picked = ["Central"]
        draft.groupPicked()
        #expect(draft.problem == "A field called “Region” already exists")
        #expect(draft.command == nil)
    }

    // MARK: Groups

    @Test func `grouping moves a member out of its old group and Save writes the group field`()
        throws
    {
        let (session, editor, undo) = dataPaneSession()
        editor.createGroup(of: "region", in: "orders")
        guard case .group(var draft)? = editor.dialog else { throw Failure("no dialog") }
        draft.members = .ready(["Central", "East", "South", "West", .null])
        #expect(draft.problem == "Pick members and group them first")
        draft.toggle("East")
        draft.toggle("West")
        draft.label = "Coasts"
        draft.groupPicked()
        #expect(draft.groups == [FieldGroup(label: "Coasts", members: ["East", "West"])])
        #expect(draft.picked.isEmpty && draft.label.isEmpty)
        // No label: the members' names
        draft.toggle("West")
        draft.toggle(.null)
        draft.groupPicked()
        #expect(
            draft.groups == [
                FieldGroup(label: "Coasts", members: ["East"]),
                FieldGroup(label: "West, Null", members: ["West", .null]),
            ])
        #expect(draft.groupLabel(of: "West") == "West, Null")
        draft.ungroup("West, Null")
        draft.includeOther = true
        editor.dialog = .group(draft)

        _ = inEvent(undo) { editor.commit() }
        let group = try #require(try orders(session).fields.last)
        guard case .group(let field) = group else { throw Failure("not a group") }
        #expect(group.name == "Region (group)")
        #expect(field.groups == [FieldGroup(label: "Coasts", members: ["East"])])
        #expect(field.includeOther)
        #expect(undoDepth(undo) == 1)
    }

    // MARK: Sets

    @Test func `a fixed set writes the ticked members`() throws {
        let (session, editor, _) = dataPaneSession()
        editor.createSet(of: "category", in: "orders")
        guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
        #expect(draft.mode == .fixed)
        draft.members = .ready(["Furniture", "Office Supplies", "Technology"])
        draft.toggle("Technology")
        editor.dialog = .set(draft)
        #expect(editor.commit())
        guard case .set(let set)? = try orders(session).fields.last else {
            throw Failure("not a set")
        }
        #expect(set.base.name == "Category set")
        #expect(set.definition == .fixed(members: ["Technology"]))
        #expect(set.base.dataType == .boolean)
    }

    @Test func `a condition set needs a value and can take it from a parameter`() throws {
        let (_, editor, _) = dataPaneSession()
        editor.createSet(of: "category", in: "orders")
        guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
        draft.mode = .condition
        #expect(draft.problem == "Type the value to compare with")
        draft.threshold = .fixed("1000")
        #expect(
            draft.definition
                == .success(
                    .condition(
                        .compare(
                            CompareCondition(
                                by: "sales", aggregation: .sum, op: .greater, value: .value(1000))))
                ))
        draft.threshold = .parameter("top_n")
        draft.op = .lessOrEqual
        #expect(
            draft.definition
                == .success(
                    .condition(
                        .compare(
                            CompareCondition(
                                by: "sales", aggregation: .sum, op: .lessOrEqual,
                                value: .parameter(ParameterRef(parameter: "top_n")))))))
    }

    @Test func `Top N takes a whole number or a parameter`() throws {
        let (_, editor, _) = dataPaneSession()
        editor.createSet(of: "state", in: "orders")
        guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
        draft.mode = .topN
        #expect(draft.n == .fixed("10"))
        draft.n = .fixed("2.5")
        #expect(draft.problem == "N must be a whole number of 1 or more")
        draft.n = .fixed("0")
        #expect(draft.problem == "N must be a whole number of 1 or more")
        draft.n = .parameter("top_n")
        draft.direction = .bottom
        draft.by = "profit"
        #expect(
            draft.definition
                == .success(
                    .topN(
                        TopN(
                            direction: .bottom, n: .parameter(ParameterRef(parameter: "top_n")),
                            by: "profit", aggregation: .sum))))
    }

    @Test func `a combined set joins two sets on the same field`() throws {
        let (session, editor, undo) = dataPaneSession()
        for members: [Scalar] in [["Technology"], ["Furniture", "Technology"]] {
            editor.createSet(of: "category", in: "orders")
            guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
            draft.picked = members
            editor.dialog = .set(draft)
            _ = inEvent(undo) { editor.commit() }
        }
        let sets = try orders(session).fields.filter { $0.source == "set" }.map(\.id)
        #expect(sets.count == 2)
        #expect(
            FieldMenuItems(
                try #require(findField(try orders(session), sets[0])), try orders(session)
            ).canCombine)

        editor.combine(sets[0], in: "orders")
        guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
        #expect(draft.mode == .combined)
        #expect(draft.leftId == sets[0] && draft.rightId == sets[1])
        #expect(draft.name == "Category set combined")
        draft.rightId = sets[0]
        #expect(draft.problem == "Pick two different sets")
        draft.rightId = sets[1]
        draft.combineOp = .intersect
        editor.dialog = .set(draft)
        _ = inEvent(undo) { editor.commit() }
        guard case .set(let combined)? = try orders(session).fields.last else {
            throw Failure("not a set")
        }
        #expect(
            combined.definition
                == .combined(CombinedSet(left: sets[0], right: sets[1], op: .intersect)))
        #expect(undoDepth(undo) == 3)
    }

    // MARK: Parameters

    @Test func `a new parameter starts as a range and validates its name`() throws {
        let (session, editor, undo) = dataPaneSession()
        editor.createParameter()
        guard case .parameter(var draft)? = editor.dialog else { throw Failure("no dialog") }
        #expect(draft.name == "Parameter 1")
        #expect(draft.shownKind == .range)
        draft.name = "top n"
        #expect(draft.problem == "A parameter called “top n” already exists")
        draft.name = "Bad [name]"
        #expect(draft.problem == "Names can’t contain [ or ]")
        draft.name = "Threshold"
        draft.minText = "30"
        #expect(draft.problem == "The minimum is above the maximum")
        draft.minText = "0"
        draft.maxText = "100"
        draft.stepText = "5"
        draft.valueText = "42"
        let built = try draft.built.get()
        #expect(built.allowed == .range(min: .number(0), max: .number(100), step: 5))
        #expect(built.value == .number(40), "the value snaps onto the steps")
        editor.dialog = .parameter(draft)
        _ = inEvent(undo) { editor.commit() }
        let parameter = try #require(session.workbook.parameters.last)
        #expect(parameter.name == "Threshold" && parameter.value == .number(40))
        #expect(parameter.id != "top_n")
        #expect(undo.undoActionName == "Create Threshold")
        #expect(undoDepth(undo) == 1)
    }

    @Test func `list values parse per line, with aliases, as the parameter's type`() throws {
        var draft = ParameterDraft(parameters: [])
        draft.kind = .list
        draft.dataType = .integer
        draft.listLines = "1 = One\n\n2\nthree"
        #expect(draft.problem == "“three”: Not a number")
        draft.listLines = "1 = One\n2\n5 = Five = 5"
        draft.valueText = "7"
        let built = try draft.built.get()
        #expect(
            built.allowed
                == .list(values: [
                    ParameterListValue(value: 1, alias: "One"), ParameterListValue(value: 2),
                    ParameterListValue(value: 5, alias: "Five = 5"),
                ]))
        #expect(built.value == 1, "a value not in the list falls back to the first")
        #expect(controlFor(built) == .list)

        draft.dataType = .string
        draft.kind = .range
        #expect(draft.shownKind == .all, "text has no range")
        draft.valueText = "  hello  "
        #expect(try draft.built.get().value == "hello")

        draft.dataType = .boolean
        draft.valueText = "maybe"
        #expect(draft.problem == "Current value: Use true or false")
    }

    @Test func `editing a parameter keeps its id and its list text`() throws {
        let (session, editor, _) = dataPaneSession()
        editor.editParameter("top_n")
        guard case .parameter(var draft)? = editor.dialog else { throw Failure("no dialog") }
        #expect(draft.title == "Edit Top N")
        #expect((draft.minText, draft.maxText, draft.stepText) == ("1", "20", "1"))
        #expect(draft.valueText == "10")
        draft.maxText = "50"
        draft.valueText = "30"
        editor.dialog = .parameter(draft)
        #expect(editor.commit())
        let parameter = try #require(findParameter(session.workbook.parameters, "top_n"))
        #expect(parameter.allowed == .range(min: .number(1), max: .number(50), step: 1))
        #expect(parameter.value == 30)
    }
}

@MainActor @Suite struct DataPaneActionTests {
    @Test func `the field menu offers what the field allows`() throws {
        let (session, _, _) = dataPaneSession()
        let dataSource = try orders(session)
        let sales = FieldMenuItems(try #require(findField(dataSource, "sales")), dataSource)
        #expect(sales.canBin && !sales.canGroup && !sales.canMakeSet)
        #expect(sales.editLabel == nil && !sales.canDelete)
        #expect(sales.hierarchyTargets.isEmpty)
        let region = FieldMenuItems(try #require(findField(dataSource, "region")), dataSource)
        #expect(!region.canBin && region.canGroup && region.canMakeSet && region.inHierarchy)
        let ratio = FieldMenuItems(try #require(findField(dataSource, "profit_ratio")), dataSource)
        #expect(ratio.editLabel == "Edit Calculation…" && ratio.canDelete)
    }

    @Test func `dropping a field on another makes a hierarchy, and it can leave it`() throws {
        let (session, editor, undo) = dataPaneSession()
        #expect(
            inEvent(undo) { editor.dropOnField("sub_category", onto: "category", in: "orders") }
                == nil)
        let made = try #require(hierarchyOf(try orders(session), "category"))
        #expect(made.levels == ["category", "sub_category"])
        #expect(made.name == "Category, Hierarchy")
        #expect(undo.undoActionName == "Add Sub-Category below Category")

        #expect(
            inEvent(undo) { editor.dropOnField("product", onto: "category", in: "orders") } == nil)
        #expect(
            hierarchyOf(try orders(session), "category")?.levels == [
                "category", "product", "sub_category",
            ])

        _ = inEvent(undo) { editor.removeFromHierarchy("product", in: "orders") }
        #expect(hierarchyOf(try orders(session), "product") == nil)
        #expect(undoDepth(undo) == 3)
    }

    @Test func `rename and delete are one step each, and a used field is refused`() throws {
        let (session, editor, undo) = dataPaneSession()
        editor.createGroup(of: "segment", in: "orders")
        guard case .group(var draft)? = editor.dialog else { throw Failure("no dialog") }
        draft.members = .ready(["Consumer", "Corporate"])
        draft.picked = ["Consumer"]
        draft.groupPicked()
        editor.dialog = .group(draft)
        _ = inEvent(undo) { editor.commit() }
        let id = try #require(try orders(session).fields.last?.id)

        editor.rename(id, in: "orders")
        guard case .rename(var rename)? = editor.dialog else { throw Failure("no rename") }
        rename.name = "Region"
        #expect(rename.problem == "A field called “Region” already exists")
        rename.name = "Buyers"
        editor.dialog = .rename(rename)
        _ = inEvent(undo) { editor.commit() }
        #expect(findField(try orders(session), id)?.name == "Buyers")

        // A bin of the group would use it: delete is refused while it does
        editor.createSet(of: id, in: "orders")
        guard case .set(var set)? = editor.dialog else { throw Failure("no set dialog") }
        set.picked = ["Consumer"]
        editor.dialog = .set(set)
        _ = inEvent(undo) { editor.commit() }
        // Outside an event group: a refusal registers nothing, and an empty group would count
        let refusal = editor.delete(id, in: "orders")
        #expect(refusal == "“Buyers set” uses “Buyers”. Change or delete it first.")
        #expect(undoDepth(undo) == 3)

        let setId = try #require(try orders(session).fields.last?.id)
        #expect(inEvent(undo) { editor.delete(setId, in: "orders") } == nil)
        #expect(inEvent(undo) { editor.delete(id, in: "orders") } == nil)
        #expect(findField(try orders(session), id) == nil)
        #expect(undo.undoActionName == "Delete Buyers")
        #expect(undoDepth(undo) == 5)
    }

    @Test func `deleting a calc takes its pills with it, in one step`() throws {
        let (session, editor, undo) = dataPaneSession()
        let uses = {
            session.workbook.sheets.flatMap(sheetPills).contains { $0.pill.field == "profit_ratio" }
        }
        #expect(uses())
        #expect(inEvent(undo) { editor.delete("profit_ratio", in: "orders") } == nil)
        #expect(findField(try orders(session), "profit_ratio") == nil)
        #expect(!uses())
        #expect(undo.undoActionName == "Delete Profit Ratio")
        #expect(undoDepth(undo) == 1)
    }

    @Test func `a parameter value is snapped and written as one step`() throws {
        let (session, editor, undo) = dataPaneSession()
        #expect(!editor.setParameterValue("top_n", 7.4), "a whole-number parameter")
        #expect(inEvent(undo) { editor.setParameterValue("top_n", 7) })
        #expect(findParameter(session.workbook.parameters, "top_n")?.value == 7)
        #expect(inEvent(undo) { editor.setParameterValue("top_n", 99) })
        #expect(findParameter(session.workbook.parameters, "top_n")?.value == 20)
        #expect(!editor.setParameterValue("top_n", "text"))
        #expect(undoDepth(undo) == 2)
        #expect(undo.undoActionName == "Set Top N")
    }

    @Test func `a slider drag is exactly one undo step`() throws {
        let (session, editor, undo) = dataPaneSession()
        let parameter = try #require(findParameter(session.workbook.parameters, "top_n"))
        var state = try #require(ParameterSliderState(parameter))
        #expect(state.value == 10 && state.lower == 1 && state.upper == 20)

        // Pointer-down on the thumb, forty moves, let go once: the live value follows the
        // pointer and nothing is written until the end
        state.begin(at: state.fraction)
        var seen: Set<Double> = []
        for step in 0...40 {
            state.drag(to: state.fraction + Double(step) / 400)
            seen.insert(state.value)
            #expect(session.workbook == SampleWorkbook.workbook, "nothing written during the drag")
        }
        #expect(seen.count > 1, "the value moved with the pointer")
        #expect(state.value == state.value.rounded(), "an integer range snaps to whole steps")
        let ended = state.end()
        let written = try #require(ended)
        #expect(inEvent(undo) { editor.setParameterValue("top_n", written) })
        #expect(undoDepth(undo) == 1)
        #expect(findParameter(session.workbook.parameters, "top_n")?.value == written)

        // A drag that ends where it started writes nothing
        var still = try #require(
            ParameterSliderState(findParameter(session.workbook.parameters, "top_n")!))
        still.begin(at: still.fraction)
        still.drag(to: still.fraction)
        let unmoved = still.end()
        #expect(unmoved == Scalar?.none)
    }

    @Test func `drill toggles a hierarchy level as one undo step`() throws {
        let (session, editor, undo) = dataPaneSession()
        session.selectSheet("sheet2")
        let sheet = try #require(session.activeSheet)
        let region = try #require(sheetPills(sheet).first { $0.pill.field == "region" }?.pill)
        let control = try #require(
            drillControl(session.workbook, sheetId: sheet.id, pillId: region.id))
        #expect(inEvent(undo) { editor.drill(pillId: region.id, title: "Region") })
        #expect(undoDepth(undo) == 1)
        #expect(
            undo.undoActionName
                == (control == .down ? "Drill down on Region" : "Drill up on Region"))
        #expect(drillControl(session.workbook, sheetId: sheet.id, pillId: region.id) != control)
    }

    @Test func `the calc editor opens with the SQL compiler as its last check`() throws {
        let (session, _, _) = try calcSession()
        let editor = DataPaneEditor(session: session)
        editor.openCalcEditor(dataSourceId: "orders")
        let model = try #require(editor.calcEditor)
        #expect(!model.isEditing)
        model.onClose?()
        #expect(editor.calcEditor == nil)
        editor.edit("profit_ratio", in: "orders")
        #expect(editor.calcEditor?.isEditing == true)
    }

    @Test func `a fake session has no calc editor`() {
        let (_, editor, _) = dataPaneSession()
        #expect(!editor.canEditCalcs)
        editor.openCalcEditor(dataSourceId: "orders")
        #expect(editor.calcEditor == nil)
    }
}

/// A real session on the sample workbook, with no data read: enough for the calc editor
@MainActor
func calcSession() throws -> (WorkbookSession, DataPaneEditor, UndoManager) {
    let undo = UndoManager()
    let session = WorkbookSession(workbook: SampleWorkbook.workbook, undoManager: undo)
    return (session, DataPaneEditor(session: session), undo)
}

/// The dialogs read members and ranges through the session's domain queries
@MainActor @Suite(.serialized) struct DataPaneDomainTests {
    @Test func `the group dialog lists a field's members from DuckDB`() async throws {
        let (session, _, _) = try await filterSession()
        defer { Task { await session.close() } }
        let editor = DataPaneEditor(session: session)
        editor.createGroup(of: "region", in: session.workbook.dataSources[0].id)
        await editor.settled()
        guard case .group(let draft)? = editor.dialog else { throw Failure("no dialog") }
        #expect(draft.members.status == .ready)
        #expect(draft.members.values == ["East", "North", "South", "West"])
    }

    @Test func `the bins dialog reads the range and suggests a size`() async throws {
        let (session, _, _) = try await filterSession()
        defer { Task { await session.close() } }
        let editor = DataPaneEditor(session: session)
        editor.createBins(of: "quantity", in: session.workbook.dataSources[0].id)
        await editor.settled()
        guard case .bin(let draft)? = editor.dialog else { throw Failure("no dialog") }
        let range = try #require(draft.range)
        #expect(range.min == 1)
        #expect(range.max > range.min)
        #expect(draft.suggested != nil)
        #expect(draft.problem == nil)
    }
}
