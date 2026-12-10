import DMSpec
import Testing

@testable import DMDashboard

@Suite struct SplitAndSizeTests {
    @Test func `shares the space by weight`() {
        #expect(
            splitLength(900, [SplitChild(min: 0, weight: 1), SplitChild(min: 0, weight: 2)]) == [
                300, 600,
            ])
    }

    @Test func `gives fixed tiles their pixels and the rest to fill tiles`() {
        let lengths = splitLength(
            1000,
            [
                SplitChild(min: 0, fixed: 240, weight: 1), SplitChild(min: 0, weight: 1),
                SplitChild(min: 0, weight: 1),
            ])
        #expect(lengths == [240, 380, 380])
    }

    @Test func `freezes a fill tile at its minimum and shares the rest again`() {
        #expect(
            splitLength(400, [SplitChild(min: 200, weight: 1), SplitChild(min: 0, weight: 3)]) == [
                200, 200,
            ])
    }

    @Test func `squeezes fixed tiles toward their minimum when fill tiles need room`() {
        // 300 for the fixed tile would leave the fill tile under its 150 minimum
        let lengths = splitLength(
            400, [SplitChild(min: 100, fixed: 300, weight: 1), SplitChild(min: 150, weight: 1)])
        #expect(lengths == [250, 150])
    }

    @Test func `distributes evenly, ignoring weights and fixed sizes`() {
        let lengths = splitLength(
            600,
            [
                SplitChild(min: 0, fixed: 50, weight: 5), SplitChild(min: 0, weight: 1),
                SplitChild(min: 0, weight: 1),
            ], evenly: true)
        #expect(lengths == [200, 200, 200])
    }

    @Test func `overflows at the minimums when even those do not fit`() {
        #expect(
            splitLength(100, [SplitChild(min: 80, weight: 1), SplitChild(min: 80, weight: 1)]) == [
                80, 80,
            ])
    }

    // MARK: canvas size

    private let none = Size(width: 0, height: 0)

    @Test func `keeps a fixed size whatever the viewport`() {
        #expect(
            canvasSize(.fixed(width: 1280, height: 800), viewport: viewport, min: none)
                == Size(width: 1280, height: 800))
    }

    @Test func `fills the viewport when automatic, but never below the minimum`() {
        #expect(canvasSize(.automatic, viewport: viewport, min: none) == viewport)
        #expect(
            canvasSize(.automatic, viewport: viewport, min: Size(width: 1200, height: 0))
                == Size(width: 1200, height: 600))
    }

    @Test func `floors a fractional viewport`() {
        #expect(
            canvasSize(.automatic, viewport: Size(width: 999.9, height: 600.5), min: none)
                == Size(width: 999, height: 600))
    }

    @Test func `clamps to the range`() {
        let range = DashboardSize.range(
            minWidth: 800, minHeight: 700, maxWidth: 900, maxHeight: 900)
        #expect(canvasSize(range, viewport: viewport, min: none) == Size(width: 900, height: 700))
    }

    @Test func `names presets`() {
        #expect(presetOf(.fixed(width: 1280, height: 800))?.name == "Desktop")
        #expect(presetOf(.fixed(width: 1281, height: 800)) == nil)
        #expect(presetOf(.automatic) == nil)
        #expect(describeSize(.fixed(width: 1280, height: 800)) == "Desktop (1280 × 800)")
        #expect(describeSize(.fixed(width: 100, height: 50)) == "100 × 50")
        #expect(describeSize(.automatic) == "Automatic")
        #expect(
            describeSize(.range(minWidth: 800, minHeight: 600, maxWidth: 1200, maxHeight: 900))
                == "800–1200 × 600–900")
    }

    @Test func `every preset is offered once`() {
        #expect(Set(sizePresets.map(\.id)).count == sizePresets.count)
    }
}
