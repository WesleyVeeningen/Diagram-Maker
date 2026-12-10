import AppKit
import UniformTypeIdentifiers

/// Picks the document class for each file type. Made before the app finishes launching, so it
/// is the shared controller AppKit uses.
public final class DocumentController: NSDocumentController {
    public override func documentClass(forType typeName: String) -> AnyClass? {
        switch typeName {
        case UTType.packagedWorkbook.identifier: PackagedWorkbookDocument.self
        case UTType.workbook.identifier: WorkbookDocument.self
        default: nil
        }
    }

    public override var defaultType: String? { UTType.workbook.identifier }

    /// File › Open offers data files next to workbooks
    public override func runModalOpenPanel(_ openPanel: NSOpenPanel, forTypes types: [String]?)
        -> Int
    {
        let data = DataFiles.contentTypes.map(\.identifier)
        return super.runModalOpenPanel(openPanel, forTypes: types.map { $0 + data })
    }

    /// A data file is never the document: it opens into the front window when that one is still
    /// blank, or into a new untitled workbook, so saving never writes over the CSV
    public override func openDocument(
        withContentsOf url: URL, display displayDocument: Bool,
        completionHandler: @escaping (NSDocument?, Bool, (any Error)?) -> Void
    ) {
        guard DataFiles.isDataFile(url) else {
            super.openDocument(
                withContentsOf: url, display: displayDocument,
                completionHandler: completionHandler)
            return
        }
        openDataFile(url, display: displayDocument, completionHandler: completionHandler)
    }
}

extension NSDocumentController {
    /// File › Open on a data file: into the front workbook when it waits for that file or is still
    /// blank, otherwise into a new untitled workbook. The completion handler gets the workbook
    /// once the file is read.
    func openDataFile(
        _ url: URL, display displayDocument: Bool,
        completionHandler: @escaping (NSDocument?, Bool, (any Error)?) -> Void
    ) {
        if let current = currentDocument as? WorkbookDocument,
            let id = current.session.dataSourceWaiting(for: url)
        {
            Task {
                do {
                    try await current.session.attachData(url, to: id)
                    noteNewRecentDocumentURL(url)
                    completionHandler(current, false, nil)
                } catch {
                    completionHandler(current, false, error)
                }
            }
            return
        }
        let document: WorkbookDocument
        if let current = currentDocument as? WorkbookDocument, current.isBlank {
            document = current
        } else {
            document = WorkbookDocument()
            addDocument(document)
            if displayDocument {
                document.makeWindowControllers()
                document.showWindows()
            }
        }
        Task {
            do {
                try await document.session.openDataFile(url)
                noteNewRecentDocumentURL(url)
                completionHandler(document, false, nil)
            } catch {
                completionHandler(document, false, error)
            }
        }
    }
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
