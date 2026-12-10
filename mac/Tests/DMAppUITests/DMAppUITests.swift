import AppKit
import CoreGraphics
import Testing

@testable import DMAppUI

/// The headless rule, enforced: nothing in the suite may show a window or take focus.
@Suite struct HeadlessTests {
    @Test func `no window is visible and the frontmost app is unchanged`() async {
        let frontmostBefore = NSWorkspace.shared.frontmostApplication?.processIdentifier

        // Give anything that was going to pop a window time to do it.
        try? await Task.sleep(for: .milliseconds(200))

        // AppKit's own window list
        let appKitWindows: [NSWindow] = NSApp?.windows ?? []
        #expect(appKitWindows.filter(\.isVisible).isEmpty)

        // The window server's list is the ground truth for this process.
        #expect(Snapshot.onScreenWindowCount() == 0)

        #expect(NSWorkspace.shared.frontmostApplication?.processIdentifier == frontmostBefore)
        let isActive: Bool = NSApp?.isActive ?? false
        #expect(!isActive)
    }
}
