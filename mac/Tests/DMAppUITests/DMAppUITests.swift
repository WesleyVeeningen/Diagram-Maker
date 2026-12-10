import AppKit
import CoreGraphics
import Testing

@testable import DMAppUI

/// The headless rule, enforced: nothing in the suite may show a window or take focus.
@Suite struct DMAppUITests {
    @Test func `module is wired up`() {
        #expect(DMAppUIModule.name == "DMAppUI")
    }

    @Test func `no window is visible and the frontmost app is unchanged`() async {
        let frontmostBefore = NSWorkspace.shared.frontmostApplication?.processIdentifier

        // Give anything that was going to pop a window time to do it.
        try? await Task.sleep(for: .milliseconds(200))

        // AppKit's own window list is empty when no NSApplication ever ran.
        let appKitWindows: [NSWindow] = NSApp?.windows ?? []
        #expect(appKitWindows.filter(\.isVisible).isEmpty)

        // The window server's list is the ground truth for this process.
        let ownPID = ProcessInfo.processInfo.processIdentifier
        let windows =
            CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID)
            as? [[String: Any]] ?? []
        let own = windows.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == ownPID }
        #expect(own.isEmpty, "the test process owns \(own.count) on-screen window(s)")

        #expect(NSWorkspace.shared.frontmostApplication?.processIdentifier == frontmostBefore)
        let isActive: Bool = NSApp?.isActive ?? false
        #expect(!isActive)
    }
}
