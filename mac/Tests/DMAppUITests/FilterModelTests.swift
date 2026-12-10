import DMCompiler
import DMCore
import DMSession
import DMSpec
import Foundation
import Testing

@testable import DMAppUI

/// The filter model, the dialog's draft and the slider's state: pure, no session, no window
/// (port of src/ui/filters/model.test.ts, plus the Mac's own pieces)
@MainActor @Suite struct FilterModelTests {
    let dataSource = SampleWorkbook.workbook.dataSources[0]

    func field(_ id: Id) -> Field { findField(dataSource, id)! }

    func filter(
        _ field: Id, date: DateOption? = nil, stage: FilterStage = .dimension,
        aggregation: Aggregation? = nil,
        condition: FilterCondition = .list(ListCondition(values: [], exclude: true))
    ) -> Filter {
        Filter(
            id: "f9", field: field, date: date, stage: stage, aggregation: aggregation,
            condition: condition)
    }

    // MARK: Which dialog a field gets

    @Test func `a string dimension gets General, Wildcard, Condition and Top`() {
        let region = filter("region")
        #expect(filterMode(region, field("region")) == .values)
        #expect(tabsFor(.values, field("region")) == [.list, .wildcard, .condition, .top])
        let draft = FilterDraft(region, dataSource: dataSource, fresh: true)
        #expect(draft.step == .condition)
        #expect(draft.tab == .list)
    }

    @Test func `a date as a moment gets relative dates and a range, a date part a list`() {
        let moments = filter("order_date", date: .trunc(.day))
        #expect(filterMode(moments, field("order_date")) == .dates)
        #expect(
            FilterDraft(moments, dataSource: dataSource).tabs
                == [.list, .relative, .range, .special])
        let years = filter("order_date", date: .part(.year))
        #expect(filterMode(years, field("order_date")) == .values)
        #expect(!FilterDraft(years, dataSource: dataSource).tabs.contains(.wildcard))
    }

    @Test func `a measure dropped on Filters asks for its aggregation first`() throws {
        let dropped = filter(
            "sales", stage: .measure, aggregation: .sum,
            condition: .range(RangeCondition(includeNull: true)))
        var draft = FilterDraft(dropped, dataSource: dataSource, fresh: true)
        #expect(draft.step == .measure)
        #expect(draft.measure == .aggregate(.sum))
        #expect(!draft.isComplete, "OK waits for Next")
        #expect(MeasureChoice.all.first == .allValues)

        // "All values": a row-level range, which can go to context
        draft.chooseMeasure(.allValues)
        draft.next()
        #expect(draft.tabs == [.range, .special])
        #expect(draft.tab == .range)
        #expect(draft.canContext)
        let rows = try #require(draft.result)
        #expect(rows.aggregation == nil)
        #expect(rows.stage == .dimension)

        // An aggregate: the measure stage, no context
        draft.chooseMeasure(.aggregate(.avg))
        #expect(!draft.canContext)
        let averaged = try #require(draft.result)
        #expect(averaged.aggregation == .avg)
        #expect(averaged.stage == .measure)

        // Opened again later, it goes straight to the range
        #expect(FilterDraft(averaged, dataSource: dataSource).step == .condition)
    }

    @Test func `each tab keeps its own draft and OK writes the one on screen`() throws {
        var draft = FilterDraft(filter("region"), dataSource: dataSource)
        draft.condition = .list(keepOnly(["West"]))
        draft.tab = .wildcard
        #expect(draft.condition == defaultCondition(.wildcard, dataSource))
        draft.condition = .wildcard(
            WildcardCondition(mode: .startsWith, pattern: "W", exclude: false))
        draft.tab = .list
        #expect(draft.condition == .list(keepOnly(["West"])))
        draft.tab = .top
        guard case .topN(let top) = draft.condition else {
            Issue.record("Top starts with a Top N")
            return
        }
        #expect(top.by == "sales" && top.n == .value(10))
        #expect(try #require(draft.result).condition == draft.condition)

        draft.tab = .condition
        draft.condition = .compare(
            CompareCondition(by: "", aggregation: .sum, op: .greater, value: .value(1)))
        #expect(!draft.isComplete, "a condition needs a field to rank by")
    }

    @Test func `Add to Context is offered on member filters only`() {
        #expect(FilterDraft(filter("region"), dataSource: dataSource).canContext)
        let measure = filter(
            "sales", stage: .measure, aggregation: .sum,
            condition: .range(RangeCondition(includeNull: false)))
        #expect(!FilterDraft(measure, dataSource: dataSource).canContext)
        var draft = FilterDraft(filter("region"), dataSource: dataSource)
        draft.inContext = true
        #expect(draft.result?.stage == .context)
    }

    // MARK: The checkbox list

    @Test func `ticking keeps an include list an include list and an exclude list an exclude list`()
    {
        let all: [Scalar] = ["East", "North", "South", "West"]
        let unticked = toggleMember(keepAll(), "West")
        #expect(unticked == ListCondition(values: ["West"], exclude: true))
        #expect(keptMembers(unticked, all) == ["East", "North", "South"])
        #expect(toggleMember(unticked, "West") == keepAll())

        let only = keepOnly(["East"])
        #expect(
            toggleMember(only, "West") == ListCondition(values: ["East", "West"], exclude: false))
        #expect(keptMembers(keepNone(), all).isEmpty)
        #expect(isKept(.null, keepAll()))
    }

    @Test func `the search matches what is on screen, ignoring case and accents`() {
        let members: [Scalar] = ["Kraków", "Malmö", "São Paulo", .number(2023), .null]
        #expect(matchingMembers(members, "krak") == ["Kraków"])
        #expect(matchingMembers(members, "malmo") == ["Malmö"])
        #expect(matchingMembers(members, "2,0") == [.number(2023)])
        #expect(matchingMembers(members, "2023", plain: true) == [.number(2023)])
        #expect(matchingMembers(members, "null") == [.null])
        #expect(matchingMembers(members, "  ") == members)
    }

    // MARK: Text

    @Test func `conditions read as one line`() {
        #expect(describeCondition(.list(keepAll())) == "All")
        #expect(describeCondition(.list(keepNone())) == "None")
        #expect(
            describeCondition(.list(ListCondition(values: ["a", "b", "c", "d"], exclude: true)))
                == "All except a, b, c +1")
        #expect(
            describeCondition(.list(keepOnly([.number(2023)])), date: .part(.year)) == "2023")
        #expect(
            describeCondition(.range(RangeCondition(min: .number(1000), includeNull: true)))
                == "At least 1,000, and null")
        #expect(
            describeCondition(
                .wildcard(WildcardCondition(mode: .startsWith, pattern: "W", exclude: true)))
                == "Not: Starts with “W”")
        #expect(
            describeCondition(
                .topN(TopN(direction: .bottom, n: .value(5), by: "sales", aggregation: .sum)),
                dataSource) == "Bottom 5 by SUM(Sales)")
        #expect(
            describeCondition(
                .relativeDate(
                    RelativeDateCondition(unit: .month, mode: .lastN, n: 3, includeNull: false)))
                == "Last 3 months")
        #expect(
            filterTitle(filter("order_date", date: .part(.year)), dataSource) == "YEAR(Order Date)")
        #expect(filterTitle(filter("sales", aggregation: .sum), dataSource) == "SUM(Sales)")
    }

    @Test func `the relative date preview names the days kept, like the compiler`() {
        func preview(_ mode: RelativeDateMode, _ unit: DateTrunc, n: Int? = nil) -> String? {
            relativePreview(
                RelativeDateCondition(unit: unit, mode: mode, n: n, includeNull: false),
                today: "2026-11-18", weekStart: .monday)
        }
        #expect(preview(.lastN, .month, n: 3) == "2026-09-01 to 2026-11-30")
        #expect(preview(.previous, .year) == "2025-01-01 to 2025-12-31")
        #expect(preview(.this, .quarter) == "2026-10-01 to 2026-12-31")
        #expect(preview(.this, .week) == "2026-11-16 to 2026-11-22")
        #expect(preview(.toDate, .month) == "2026-11-01 to 2026-11-18")
        #expect(preview(.this, .day) == "2026-11-18")
        #expect(preview(.this, .hour) == nil)
    }

    @Test func `a date aggregate keeps a date slider, a count of dates is a number`() {
        #expect(rangeType(.date, nil) == .date)
        #expect(rangeType(.date, .max) == .date)
        #expect(rangeType(.date, .countd) == .number)
        #expect(rangeType(.float, .sum) == .number)
    }

    // MARK: The slider

    @Test func `a slider drag only writes when it is let go`() throws {
        let domain = FilterDomain(status: .ready, min: .number(0), max: .number(1000))
        let original = RangeCondition(includeNull: false)
        var state = try #require(
            RangeSliderState(condition: original, domain: domain, type: .number))
        #expect(state.step == 10)

        // Grabbed a little right of the low thumb: it keeps that offset, it doesn't jump
        state.begin(at: 0.02)
        #expect(state.dragging?.thumb == .low)
        var written: [RangeCondition] = []
        for x in stride(from: 0.02, through: 0.40, by: 0.01) { state.drag(to: x) }
        #expect(state.low == 380)
        // Past the other thumb, it stops there
        state.drag(to: 1.5)
        #expect(state.low == state.high)
        state.drag(to: 0.32)
        if let condition = state.end(original) { written.append(condition) }
        #expect(written == [RangeCondition(min: .number(300), includeNull: false)])
        #expect(state.dragging == nil)

        // Let go where it started: nothing to write
        var still = try #require(
            RangeSliderState(condition: original, domain: domain, type: .number))
        still.begin(at: 1)
        #expect(still.dragging?.thumb == .high)
        #expect(still.end(original) == nil)
    }

    @Test func `a date slider moves by whole days and writes ISO dates`() throws {
        let domain = FilterDomain(status: .ready, min: "2023-01-05", max: "2023-12-28")
        var state = try #require(
            RangeSliderState(
                condition: RangeCondition(max: .text("2023-06-30"), includeNull: false),
                domain: domain, type: .date))
        #expect(state.label(.low) == "2023-01-05")
        #expect(state.label(.high) == "2023-06-30")
        state.nudge(.high, by: 1)
        #expect(
            state.condition(RangeCondition(includeNull: false))
                == RangeCondition(max: .text("2023-07-01"), includeNull: false))
        #expect(
            RangeSliderState(
                condition: RangeCondition(includeNull: false), domain: .none, type: .date)
                == nil)
    }
}
