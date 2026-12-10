import AppKit

/// One row of the command table the main menu is built from (architecture §8.3). The same table
/// is what MainMenuTests checks: a real key press can't reach the menu bar without a window.
public struct MenuCommand: Sendable {
    public var title: String
    /// The key equivalent, "" for none
    public var key: String
    public var modifiers: NSEvent.ModifierFlags
    /// Sent down the responder chain. `nil` makes a submenu holder (Open Recent).
    public var action: Selector?

    public init(
        _ title: String, key: String = "", modifiers: NSEvent.ModifierFlags = .command,
        action: Selector?
    ) {
        self.title = title
        self.key = key
        self.modifiers = modifiers
        self.action = action
    }
}

public enum MenuItemSpec: Sendable {
    case command(MenuCommand)
    case separator
    /// Open Recent: AppKit fills it, finding it by its Clear Menu item
    case openRecent
}

public struct MenuSpec: Sendable {
    public var title: String
    public var items: [MenuItemSpec]
}

/// The main menu: the app menu, File, Edit, View, Window and Help. Data, Worksheet, Dashboard,
/// Story, Analysis and Format come with the features they hold.
public enum MainMenu {
    public static let appName = "Diagram Maker"

    public static var table: [MenuSpec] {
        [
            MenuSpec(
                title: appName,
                items: [
                    .command(
                        MenuCommand(
                            "About \(appName)",
                            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)))),
                    .separator,
                    .command(
                        MenuCommand(
                            "Settings…", key: ",", action: Selector(("showSettingsWindow:")))),
                    .separator,
                    .command(
                        MenuCommand(
                            "Hide \(appName)", key: "h", action: #selector(NSApplication.hide(_:)))),
                    .command(
                        MenuCommand(
                            "Hide Others", key: "h", modifiers: [.command, .option],
                            action: #selector(NSApplication.hideOtherApplications(_:)))),
                    .command(
                        MenuCommand(
                            "Show All", action: #selector(NSApplication.unhideAllApplications(_:)))),
                    .separator,
                    .command(
                        MenuCommand(
                            "Quit \(appName)", key: "q",
                            action: #selector(NSApplication.terminate(_:)))),
                ]),
            MenuSpec(
                title: "File",
                items: [
                    .command(
                        MenuCommand(
                            "New", key: "n", action: #selector(NSDocumentController.newDocument(_:))
                        )),
                    .command(
                        MenuCommand(
                            "Open…", key: "o",
                            action: #selector(NSDocumentController.openDocument(_:)))),
                    .openRecent,
                    .separator,
                    .command(
                        MenuCommand("Close", key: "w", action: #selector(NSWindow.performClose(_:)))
                    ),
                    .command(
                        MenuCommand("Save…", key: "s", action: #selector(NSDocument.save(_:)))),
                    .command(
                        MenuCommand(
                            "Duplicate", key: "s", modifiers: [.command, .shift],
                            action: #selector(NSDocument.duplicate(_:)))),
                    .command(MenuCommand("Rename…", action: #selector(NSDocument.rename(_:)))),
                    .command(MenuCommand("Move To…", action: #selector(NSDocument.move(_:)))),
                    .command(
                        MenuCommand(
                            "Revert To Saved", action: #selector(NSDocument.revertToSaved(_:)))),
                ]),
            MenuSpec(
                title: "Edit",
                items: [
                    .command(MenuCommand("Undo", key: "z", action: Selector(("undo:")))),
                    .command(
                        MenuCommand(
                            "Redo", key: "z", modifiers: [.command, .shift],
                            action: Selector(("redo:")))),
                    .separator,
                    .command(MenuCommand("Cut", key: "x", action: #selector(NSText.cut(_:)))),
                    .command(MenuCommand("Copy", key: "c", action: #selector(NSText.copy(_:)))),
                    .command(MenuCommand("Paste", key: "v", action: #selector(NSText.paste(_:)))),
                    .command(MenuCommand("Delete", action: #selector(NSText.delete(_:)))),
                    .command(
                        MenuCommand("Select All", key: "a", action: #selector(NSText.selectAll(_:)))
                    ),
                    .separator,
                    .command(
                        MenuCommand(
                            "Find Field", key: "f",
                            action: #selector(WorkbookWindowController.findField(_:)))),
                ]),
            MenuSpec(
                title: "View",
                items: [
                    .command(
                        MenuCommand(
                            "Hide Data Pane", key: "s", modifiers: [.command, .control],
                            action: #selector(WorkbookWindowController.toggleDataPane(_:)))),
                    .command(
                        MenuCommand(
                            "Hide Cards", key: "c", modifiers: [.command, .control, .shift],
                            action: #selector(WorkbookWindowController.toggleCards(_:)))),
                    .separator,
                    .command(
                        MenuCommand(
                            "Enter Full Screen", key: "f", modifiers: [.command, .control],
                            action: #selector(NSWindow.toggleFullScreen(_:)))),
                ]),
            MenuSpec(
                title: "Window",
                items: [
                    .command(
                        MenuCommand(
                            "Minimize", key: "m", action: #selector(NSWindow.performMiniaturize(_:))
                        )),
                    .command(MenuCommand("Zoom", action: #selector(NSWindow.performZoom(_:)))),
                    .separator,
                    .command(
                        MenuCommand(
                            "Bring All to Front",
                            action: #selector(NSApplication.arrangeInFront(_:)))),
                ]),
            MenuSpec(
                title: "Help",
                items: [
                    .command(
                        MenuCommand(
                            "\(appName) Help", key: "?",
                            action: #selector(NSApplication.showHelp(_:))))
                ]),
        ]
    }

    /// The menu bar, from the table
    public static func build() -> NSMenu {
        let bar = NSMenu(title: "Main Menu")
        for spec in table {
            let menu = NSMenu(title: spec.title)
            for item in spec.items { menu.addItem(menuItem(item)) }
            let holder = NSMenuItem(title: spec.title, action: nil, keyEquivalent: "")
            holder.submenu = menu
            bar.addItem(holder)
            switch spec.title {
            case "Window": NSApp?.windowsMenu = menu
            case "Help": NSApp?.helpMenu = menu
            default: break
            }
        }
        return bar
    }

    private static func menuItem(_ spec: MenuItemSpec) -> NSMenuItem {
        switch spec {
        case .separator:
            return .separator()
        case .openRecent:
            let item = NSMenuItem(title: "Open Recent", action: nil, keyEquivalent: "")
            let submenu = NSMenu(title: "Open Recent")
            submenu.addItem(
                NSMenuItem(
                    title: "Clear Menu",
                    action: #selector(NSDocumentController.clearRecentDocuments(_:)),
                    keyEquivalent: ""))
            item.submenu = submenu
            return item
        case .command(let command):
            let item = NSMenuItem(
                title: command.title, action: command.action, keyEquivalent: command.key)
            item.keyEquivalentModifierMask = command.modifiers
            return item
        }
    }
}
