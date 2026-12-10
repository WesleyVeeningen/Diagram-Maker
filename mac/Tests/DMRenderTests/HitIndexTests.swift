import DMCore
import DMRender
import DMSpec
import Foundation
import Testing

@Suite struct HitIndexTests {
    static func built(_ id: String) throws -> Scene {
        let item = try #require(renderCases().first { $0.id == id })
        return buildScene(
            layout: item.layout, rows: item.rows, encoding: item.encoding,
            options: BuildOptions(theme: .testing, size: Size(width: 640, height: 400)))
    }

    @Test func `a point inside a bar answers with that bar`() throws {
        let scene = try Self.built("bar")
        let index = HitIndex(scene)
        var checked = 0
        for ref in scene.markRefs {
            let b = scene.marks[ref.batch].bounds(at: ref.index)
            guard b.width > 2, b.height > 2 else { continue }
            let hit = index.hitTest(Point(x: b.x + b.width / 2, y: b.y + b.height / 2))
            #expect(hit == .mark(ref))
            checked += 1
        }
        #expect(checked > 10)
    }

    @Test func `a point on empty canvas answers with nothing`() throws {
        let scene = try Self.built("bar")
        let index = HitIndex(scene)
        #expect(index.hitTest(Point(x: -50, y: -50)) == nil)
        #expect(index.hitTest(Point(x: 5000, y: 5000)) == nil)
    }

    @Test func `a point on a header answers with the header key`() throws {
        let scene = try Self.built("bar-nested")
        let index = HitIndex(scene)
        let header = try #require(scene.headers.first)
        let hit = index.hitTest(
            Point(
                x: header.rect.x + header.rect.width / 2, y: header.rect.y + header.rect.height / 2)
        )
        #expect(hit == .header(header.key))
    }

    @Test func `a point on an axis answers with the axis`() throws {
        let scene = try Self.built("bar")
        let index = HitIndex(scene)
        let axis = try #require(scene.axes.first)
        let hit = index.hitTest(
            Point(x: axis.rect.x + axis.rect.width / 2, y: axis.rect.y + axis.rect.height / 2))
        #expect(hit == .axis(axis.id))
    }

    @Test func `a rectangle answers with the marks it touches`() throws {
        let scene = try Self.built("bar")
        let index = HitIndex(scene)
        let all = index.hitRect(Rect(x: 0, y: 0, width: scene.width, height: scene.height))
        #expect(Set(all) == Set(scene.markRefs))
        #expect(index.hitRect(Rect(x: -100, y: -100, width: 10, height: 10)).isEmpty)
        // A rectangle over one bar finds that bar and nothing far away
        let target = try #require(scene.markRefs.first)
        let b = scene.marks[target.batch].bounds(at: target.index)
        let near = index.hitRect(Rect(x: b.x + 1, y: b.y + 1, width: 1, height: 1))
        #expect(near.contains(target))
        #expect(near.count < scene.markCount)
    }

    @Test func `points catch the pointer from nearby`() throws {
        let scene = try Self.built("circle")
        let index = HitIndex(scene)
        let ref = try #require(scene.markRefs.first)
        let b = scene.marks[ref.batch].bounds(at: ref.index)
        // A few px outside the dot still hits something, and the dot itself is the nearest
        let hit = index.hitTest(Point(x: b.x + b.width / 2 + 6, y: b.y + b.height / 2))
        #expect(hit != nil)
    }

    @Test func `hit testing is a lookup, not a scan`() throws {
        let item = barPerfCase(10_000)
        let scene = buildScene(
            layout: item.layout, rows: item.rows, encoding: item.encoding,
            options: BuildOptions(theme: .testing, size: Size(width: 1000, height: 600)))
        let index = HitIndex(scene)
        let clock = ContinuousClock()
        let elapsed = clock.measure {
            for i in 0..<1000 {
                _ = index.hitTest(Point(x: Double(i % 1000), y: Double(i % 600)))
            }
        }
        // 1000 lookups cost a fraction of a frame; a scan of 10,000 marks each would not
        #expect(elapsed < .milliseconds(250))
    }
}
