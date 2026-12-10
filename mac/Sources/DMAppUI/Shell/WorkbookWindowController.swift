import AppKit
import DMSession
import DMSpec
import SwiftUI

/// The document's window: toolbar, tabbing, and the SwiftUI shell
public final class WorkbookWindowController: NSWindowController, NSToolbarDelegate,
    NSMenuItemValidation
{
    let controller: DragController
    let layout: ShellLayout
    let showMe = ShowMePopover()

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

    /// The Show Me popover, under its toolbar button
    @objc public func toggleShowMe(_ sender: Any?) {
        guard
            let item = window?.toolbar?.items.first(where: { $0.itemIdentifier == Self.showMeItem })
        else { return }
        showMe.toggle(from: item, session: controller.session)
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
    static let showMeItem = NSToolbarItem.Identifier("showMe")

    public func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            Self.dataPaneItem, .sidebarTrackingSeparator, Self.cardsItem, .flexibleSpace,
            Self.showMeItem, .share,
        ]
    }

    public func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    public func toolbar(
        _ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        if identifier == .share {
            // Share/: the share picker with the workbook and an image of the sheet (#105)
            return ShareToolbarItem { [weak self] in self?.document as? WorkbookDocument }
        }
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
        case Self.showMeItem:
            item.label = "Show Me"
            item.image = NSImage(
                systemSymbolName: "chart.bar.doc.horizontal",
                accessibilityDescription: "Show Me: chart types for the fields in the view")
            item.action = #selector(toggleShowMe(_:))
        default:
            return nil
        }
        item.toolTip = item.label
        item.isBordered = true
        item.target = self
        return item
    }
}
