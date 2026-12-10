import AppKit
import DMSession
import DMSpec
import DMWorkbook
import SwiftUI
import UniformTypeIdentifiers

// The AppKit lifecycle (architecture §8.1): one NSDocument per open file, its window built in
// code, SwiftUI inside an NSHostingController. DocumentGroup is not used: an NSDocument can be
// made, read and written in a test with no window.

extension UTType {
    /// `.dmw`: a workbook as JSON. The `app.diagrammaker` prefix is a placeholder (§14, Q1).
    nonisolated public static let workbook = UTType(
        exportedAs: "app.diagrammaker.workbook", conformingTo: .json)
    /// `.dmwx`: a workbook with its data packaged in. Not a zip archive as far as the system
    /// knows, so Archive Utility never claims it.
    nonisolated public static let packagedWorkbook = UTType(
        exportedAs: "app.diagrammaker.packaged-workbook", conformingTo: .data)
}

public enum WorkbookDocumentError: Error, LocalizedError {
    case unreadable(String)
    case packagedNotSupportedYet

    public var errorDescription: String? {
        switch self {
        case .unreadable(let message): message
        case .packagedNotSupportedYet: "Packaged workbooks (.dmwx) can't be opened yet."
        }
    }
}

/// One open workbook. It reads and writes `.dmw` through DMWorkbook and keeps the workbook in a
/// `WorkbookSession`, whose edits register on this document's undo manager, so the dirty dot and
/// autosave follow them. A new document is empty until a data file is opened into it.
@objc(WorkbookDocument)
public final class WorkbookDocument: NSDocument {
    public private(set) var session: WorkbookSession
    public let layout = ShellLayout()

    public override init() {
        session = WorkbookSession()
        super.init()
        session.undoManager = undoManager
        hasUndoManager = true
    }

    /// Nothing in it yet: a data file opened from File › Open goes into this window
    public var isBlank: Bool {
        session.workbook.dataSources.isEmpty && fileURL == nil && !isDocumentEdited
    }

    public override func close() {
        let session = session
        super.close()
        Task { await session.close() }
    }

    nonisolated public override class var autosavesInPlace: Bool { true }

    nonisolated public override class var readableTypes: [String] {
        [UTType.workbook.identifier, UTType.packagedWorkbook.identifier]
    }

    nonisolated public override class var writableTypes: [String] { [UTType.workbook.identifier] }

    nonisolated public override class func isNativeType(_ type: String) -> Bool {
        type == UTType.workbook.identifier || type == UTType.packagedWorkbook.identifier
    }

    /// Documents are read on the main thread (`canConcurrentlyReadDocuments` stays false)
    nonisolated public override func read(from data: Data, ofType typeName: String) throws {
        guard typeName != UTType.packagedWorkbook.identifier else {
            throw WorkbookDocumentError.packagedNotSupportedYet
        }
        let result = openWorkbook(data: data)
        guard let workbook = result.workbook else {
            let message = result.diagnostics.first?.message ?? "This file isn't a workbook"
            throw WorkbookDocumentError.unreadable(message)
        }
        MainActor.assumeIsolated {
            let previous = session
            session = WorkbookSession(workbook: workbook, undoManager: undoManager)
            Task { await previous.close() }
        }
    }

    public override func data(ofType typeName: String) throws -> Data {
        saveWorkbookData(session.workbook)
    }

    public override func makeWindowControllers() {
        addWindowController(WorkbookWindowController(document: self))
    }
}

/// The document's window: toolbar, tabbing, and the SwiftUI shell
public final class WorkbookWindowController: NSWindowController, NSToolbarDelegate,
    NSMenuItemValidation
{
    let controller: DragController
    let layout: ShellLayout

    public init(document: WorkbookDocument) {
        controller = DragController(session: document.session)
        layout = document.layout
        let hosting = NSHostingController(
            rootView: ShellView(controller: controller, layout: layout))
        hosting.sizingOptions = []
        let window = NSWindow(contentViewController: hosting)
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        window.setContentSize(NSSize(width: 1280, height: 800))
        window.contentMinSize = NSSize(width: 860, height: 520)
        window.tabbingMode = .preferred
        window.titlebarSeparatorStyle = .line
        super.init(window: window)
        shouldCascadeWindows = true
        windowFrameAutosaveName = "Workbook"

        let toolbar = NSToolbar(identifier: "Workbook")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        window.toolbarStyle = .unified
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Windows are built in code") }

    // MARK: Actions (View menu and toolbar)

    /// From the toolbar the pane slides; from the keyboard (⌃⌘S) it changes at once
    @objc public func toggleDataPane(_ sender: Any?) {
        animatedUnlessKeyboard { layout.dataPane.toggle() }
    }

    @objc public func toggleCards(_ sender: Any?) {
        animatedUnlessKeyboard { layout.cards.toggle() }
    }

    @objc public func findField(_ sender: Any?) {
        layout.searchFocusRequest += 1
    }

    private func animatedUnlessKeyboard(_ change: () -> Void) {
        let fromKeyboard = NSApp.currentEvent?.type == .keyDown
        let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if fromKeyboard || reduceMotion {
            withoutAnimation(change)
        } else {
            withAnimation(.easeInOutToken(Tokens.Duration.slow), change)
        }
    }

    public func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        switch menuItem.action {
        case #selector(toggleDataPane(_:)):
            menuItem.title = layout.dataPane.isCollapsed ? "Show Data Pane" : "Hide Data Pane"
        case #selector(toggleCards(_:)):
            menuItem.title = layout.cards.isCollapsed ? "Show Cards" : "Hide Cards"
        default: break
        }
        return true
    }

    // MARK: Toolbar

    static let dataPaneItem = NSToolbarItem.Identifier("dataPane")
    static let cardsItem = NSToolbarItem.Identifier("cards")

    public func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [Self.dataPaneItem, .sidebarTrackingSeparator, Self.cardsItem, .flexibleSpace]
    }

    public func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    public func toolbar(
        _ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: identifier)
        switch identifier {
        case Self.dataPaneItem:
            item.label = "Data Pane"
            item.image = NSImage(
                systemSymbolName: "sidebar.left", accessibilityDescription: "Data pane")
            item.action = #selector(toggleDataPane(_:))
        case Self.cardsItem:
            item.label = "Cards"
            item.image = NSImage(
                systemSymbolName: "rectangle.leadingthird.inset.filled",
                accessibilityDescription: "Pages, filters and marks")
            item.action = #selector(toggleCards(_:))
        default:
            return nil
        }
        item.toolTip = item.label
        item.isBordered = true
        item.target = self
        return item
    }
}
