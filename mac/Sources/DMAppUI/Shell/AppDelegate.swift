import AppKit
import UniformTypeIdentifiers

/// Picks the document class for each file type. Made before the app finishes launching, so it
/// is the shared controller AppKit uses.
public final class DocumentController: NSDocumentController {
    public override func documentClass(forType typeName: String) -> AnyClass? {
        WorkbookDocument.isNativeType(typeName) ? WorkbookDocument.self : nil
    }

    public override var defaultType: String? { UTType.workbook.identifier }
}

/// The app's lifecycle: the document controller, the menu bar, and a new window when the app
/// opens with nothing else to show
public final class AppDelegate: NSObject, NSApplicationDelegate {
    public override init() {
        super.init()
    }

    public func applicationWillFinishLaunching(_ notification: Notification) {
        _ = DocumentController()
        NSApp.mainMenu = MainMenu.build()
    }

    public func applicationShouldOpenUntitledFile(_ sender: NSApplication) -> Bool {
        true
    }

    public func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool {
        true
    }
}

/// Starts the app. `main.swift` in the app target calls this and nothing else.
@MainActor public func runApp() {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}
