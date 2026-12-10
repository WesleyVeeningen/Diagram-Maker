import AppKit
import DMSession
import DMSpec

// One table of commands drives the menu bar, the toolbar and the context menus (architecture
// §8.3). A row has a title, a key equivalent, an enabled rule and an action, and the tests read
// the rows: a real key press can't reach the menu bar without a window.

/// Every command in the table. The raw value is the toolbar item identifier too.
public enum CommandID: String, CaseIterable, Sendable {
    // File
    case connectToData, exportPNG, exportSVG, exportPDF, exportCSV, share, pageSetup, print
    // Edit (Undo and Redo go through the responder chain, see `CommandTable`)
    case undo, redo
    // Data
    case newDataSource, refreshDataSource, editDataSource
    // Worksheet
    case newWorksheet, duplicateSheet, swapRowsColumns, clearSheet
    // Dashboard, Story
    case newDashboard, newStory
    // Analysis
    case aggregateMeasures, createCalculatedField, createParameter
    // Format
    case formatFont, formatAlignment, formatShading, formatBorders, formatLines
    // View
    case showMe, presentationMode
    // Window
    case previousSheet, nextSheet
}

/// What a command's enabled rule and title can look at: the session of the document in front, if
/// there is one
public struct CommandContext {
    public var session: WorkbookSession?

    public init(session: WorkbookSession?) { self.session = session }

    public var undoManager: UndoManager? { session?.undoManager }

    /// The data source a new sheet would read: the active sheet's, else the first
    var dataSourceId: Id? {
        let active = session?.activeSheet?.dataSourceId
        return active ?? session?.workbook.dataSources.first?.id
    }

    /// The sheets in tab order, for Next and Previous Sheet
    var sheetIds: [Id] {
        guard let workbook = session?.workbook else { return [] }
        return workbook.order.filter { findSheet(workbook, $0) != nil }
    }

    /// Where Next (+1) or Previous (-1) Sheet would go. No wrap-around, like tabs.
    func neighbour(_ step: Int) -> Id? {
        guard let active = session?.activeSheetId, let index = sheetIds.firstIndex(of: active)
        else { return nil }
        let target = index + step
        return sheetIds.indices.contains(target) ? sheetIds[target] : nil
    }
}

/// One row. A row with `perform` acts on the session of the document in front and is run by
/// `CommandRouter`. A row with only a `selector` goes down the responder chain, where AppKit and
/// the window controller validate it. A row with neither is present and disabled: it belongs to a
/// later issue.
public struct MenuCommand {
    public var id: CommandID?
    public var title: String
    /// The key equivalent, "" for none
    public var key: String
    public var modifiers: NSEvent.ModifierFlags
    /// SF Symbol for the toolbar
    public var symbol: String?
    public var selector: Selector?
    public var perform: ((WorkbookSession) -> Void)?
    /// For rows the table enables itself. Rows on the responder chain answer true here and let
    /// AppKit decide.
    public var isEnabled: (CommandContext) -> Bool
    /// The title to show right now: "Undo Add Region to Rows"
    public var displayTitle: (CommandContext) -> String

    public init(
        _ title: String, id: CommandID? = nil, key: String = "",
        modifiers: NSEvent.ModifierFlags = .command, symbol: String? = nil,
        action: Selector? = nil, perform: ((WorkbookSession) -> Void)? = nil,
        isEnabled: ((CommandContext) -> Bool)? = nil,
        displayTitle: ((CommandContext) -> String)? = nil
    ) {
        self.id = id
        self.title = title
        self.key = key
        self.modifiers = modifiers
        self.symbol = symbol
        self.selector = action
        self.perform = perform
        // Present but not wired yet: disabled
        self.isEnabled = isEnabled ?? { _ in action != nil || perform != nil }
        self.displayTitle = displayTitle ?? { _ in title }
    }

    /// What the menu item sends
    public var action: Selector? {
        perform == nil ? selector : #selector(CommandRouter.perform(_:))
    }

    /// Present in the menu, not wired up yet
    public var isPlaceholder: Bool { action == nil }
}

public enum MenuItemSpec {
    case command(MenuCommand)
    case separator
    /// Open Recent: AppKit fills it, finding it by its Clear Menu item
    case openRecent
    case submenu(String, [MenuItemSpec])
}

public struct MenuSpec {
    public var title: String
    public var items: [MenuItemSpec]
}

extension MenuItemSpec {
    /// Every command in this item, submenus included
    var commands: [MenuCommand] {
        switch self {
        case .command(let command): [command]
        case .submenu(_, let items): items.flatMap(\.commands)
        case .separator, .openRecent: []
        }
    }
}

/// A key that is not a character: the arrows, F7
enum SpecialKey {
    static let leftArrow = String(UnicodeScalar(NSLeftArrowFunctionKey)!)
    static let rightArrow = String(UnicodeScalar(NSRightArrowFunctionKey)!)
    static let f7 = String(UnicodeScalar(NSF7FunctionKey)!)
}

public enum CommandTable {
    /// Every row of every menu that has an id, by id
    public static func row(_ id: CommandID) -> MenuCommand? {
        MainMenu.table.flatMap { $0.items.flatMap(\.commands) }.first { $0.id == id }
    }

    /// A menu item for a row: for context menus, and the menu bar itself
    @MainActor
    public static func menuItem(_ command: MenuCommand) -> NSMenuItem {
        let item = NSMenuItem(
            title: command.title, action: command.action, keyEquivalent: command.key)
        item.keyEquivalentModifierMask = command.modifiers
        if let id = command.id {
            item.representedObject = id.rawValue
            if command.perform != nil { item.target = CommandRouter.shared }
        }
        if let symbol = command.symbol {
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: command.title)
        }
        return item
    }

    /// A context menu made of rows of the table. The router validates each item against the
    /// document in front when the menu opens.
    @MainActor
    public static func contextMenu(_ ids: [CommandID]) -> NSMenu {
        let menu = NSMenu()
        for id in ids {
            if let command = row(id) { menu.addItem(menuItem(command)) }
        }
        return menu
    }

    /// A toolbar item for a row. Its identifier is the command id.
    @MainActor
    public static func toolbarItem(_ id: CommandID) -> NSToolbarItem? {
        guard let command = row(id), command.perform != nil else { return nil }
        let item = NSToolbarItem(itemIdentifier: NSToolbarItem.Identifier(id.rawValue))
        item.label = command.title
        item.toolTip = command.title
        item.image = command.symbol.flatMap {
            NSImage(systemSymbolName: $0, accessibilityDescription: command.title)
        }
        item.target = CommandRouter.shared
        item.action = command.action
        item.isBordered = true
        return item
    }
}
