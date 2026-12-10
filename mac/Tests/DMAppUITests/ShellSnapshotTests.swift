import AppKit
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// The shell with the fake session, light and dark, drawn offscreen and compared with the
/// committed images
@MainActor @Suite(.serialized) struct ShellSnapshotTests {
    static let size = CGSize(width: 1280, height: 800)

    static func shell() -> (ShellView, DragController) {
        let controller = DragController(session: FakeSession(workbook: SampleWorkbook.workbook))
        return (ShellView(controller: controller, layout: ShellLayout()), controller)
    }

    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `the shell`(theme: String, appearance: NSAppearance.Name) throws {
        let (view, _) = Self.shell()
        let bitmap = try Snapshot.render(view, size: Self.size, appearance: appearance)
        try Snapshot.assertMatches(bitmap, named: "shell-\(theme)")
    }

    /// A field held over Rows: the ghost, the violet target and the insertion line
    @Test(arguments: [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)])
    func `a pill in flight over Rows`(theme: String, appearance: NSAppearance.Name) throws {
        let (view, controller) = Self.shell()
        let bitmap = try Snapshot.render(view, size: Self.size, appearance: appearance) {
            guard let source = controller.frame(of: .field("region")),
                let rows = controller.geometries().first(where: { $0.target == .shelf(.rows) })
            else {
                Issue.record("geometry was not reported")
                return
            }
            let grab = CGPoint(x: source.minX + 20, y: source.midY)
            controller.press(
                .field("region"),
                text: pillText(
                    Pill(id: "", field: "region"), SampleWorkbook.workbook.dataSources[0]),
                source: source, at: grab)
            controller.move(to: CGPoint(x: grab.x + 40, y: grab.y - 10))
            controller.move(to: CGPoint(x: rows.listFrame.maxX - 300, y: rows.frame.midY + 6))
        }
        #expect(controller.drag?.slot?.target == .shelf(.rows))
        try Snapshot.assertMatches(bitmap, named: "shell-dragging-\(theme)")
    }
}
