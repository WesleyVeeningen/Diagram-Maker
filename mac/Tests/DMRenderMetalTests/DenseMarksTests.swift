import CoreGraphics
import DMRender
import Testing

@testable import DMRenderMetal

/// Which batches go dense, and the scenes handed to the two backends
@Suite struct DenseMarksTests {
    @Test func `a scene under the threshold stays on Core Graphics`() {
        let s = scene(of: perfCase(500))
        #expect(DenseMarks(s, threshold: 1_000).isEmpty)
        #expect(!DenseMarks(s, threshold: 100).isEmpty)
        #expect(DenseMarks(s, threshold: 100).markCount == 500)
    }

    @Test func `the remainder has the dense batches emptied and the same layout`() {
        let s = scene(of: perfCase(500))
        let marks = DenseMarks(s, threshold: 100)
        let rest = marks.remainder(of: s)
        #expect(rest.marks.count == s.marks.count)
        #expect(rest.markCount == 0)
        #expect(rest.panes == s.panes)
        // The input is untouched
        #expect(s.markCount == 500)
    }

    @Test func `the overlay keeps only the hovered and selected dense marks`() throws {
        let s = scene(of: perfCase(2_000))
        let marks = DenseMarks(s, threshold: 100)
        let batch = try #require(s.marks.first)
        let picked = [batch.key[20], batch.key[30]]
        let selected = marks.indices(of: picked, in: s)
        #expect(selected[0] == [20, 30])
        let hover = MarkRef(id: batch.firstID + 10, batch: 0, index: 10)
        let overlay = marks.overlay(of: s, hover: hover, selected: selected)
        #expect(overlay.markCount == 3)
        // A selected mark that is also hovered is kept once
        let same = MarkRef(id: batch.firstID + 20, batch: 0, index: 20)
        #expect(marks.overlay(of: s, hover: same, selected: selected).markCount == 2)
        #expect(marks.overlay(of: s).markCount == 0)
    }

    @Test func `text, lines and other symbols are not dense`() {
        let s = scene(of: perfCase(500))
        var text = s.marks[0]
        text.kind = .text
        #expect(!DenseMarks.canDraw(text))
        var point = s.marks[0]
        point.kind = .point
        #expect(!DenseMarks.canDraw(point))
    }

    @Test func `the cap is a million with Metal and a hundred thousand without`() {
        #expect(MarkCap.limit(metalAvailable: true) == 1_000_000)
        #expect(MarkCap.limit(metalAvailable: false) == 100_000)
        #expect(MarkCap.afterConfirmation == 1_000_000)
    }

    @Test func `the instance is 32 bytes, as the shader reads it`() {
        #expect(MemoryLayout<DenseInstance>.stride == 32)
    }
}
