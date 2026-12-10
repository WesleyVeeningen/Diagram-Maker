import AppKit
import DMExport
import DMSession

/// The main menu, built from the table below (the types are in CommandTable.swift). Data,
/// Worksheet, Dashboard, Story, Analysis and Format hold the commands the web app keeps in its
/// top bar, pill menus and dialogs; the ones whose feature is a later issue are present and
/// disabled. Shortcuts follow the Mac where it has an answer and docs/recon/dashboards-sharing.md
/// §6.1 for the rest. Where the web's key is taken on the Mac (⌘M is Minimize), the command gets
/// the nearest free one and the table says so.
/// The main menu: the app menu, File, Edit, View, Window and Help. Data, Worksheet, Dashboard,
/// Story, Analysis and Format come with the features they hold.
public enum MainMenu {
    public static let appName = "Diagram Maker"

    public static var table: [MenuSpec] {
        [
            appMenu, fileMenu, editMenu, dataMenu, worksheetMenu, dashboardMenu, storyMenu,
            analysisMenu, formatMenu, viewMenu, windowMenu, helpMenu,
        ]
    }

    /// A row for a feature that belongs to a later issue: in the menu, disabled
    private static func later(
        _ title: String, _ id: CommandID? = nil, key: String = "",
        modifiers: NSEvent.ModifierFlags = .command
    ) -> MenuItemSpec {
        .command(MenuCommand(title, id: id, key: key, modifiers: modifiers))
    }

    /// A File › Export row: asks where to save, then DMExport writes the file
    private static func exportRow(_ title: String, _ id: CommandID, _ format: ExportFormat)
        -> MenuItemSpec
    {
        .command(
            MenuCommand(
                title, id: id,
                perform: { session in ExportCommands.run(format, session: session) },
                isEnabled: { ExportCommands.canExport(format, $0) }))
    }

    private static func system(
        _ title: String, key: String = "", modifiers: NSEvent.ModifierFlags = .command,
        _ action: Selector
    ) -> MenuItemSpec {
        .command(MenuCommand(title, key: key, modifiers: modifiers, action: action))
    }

    private static var appMenu: MenuSpec {
        MenuSpec(
            title: appName,
            items: [
                system(
                    "About \(appName)", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
                .separator,
                system("Settings…", key: ",", Selector(("showSettingsWindow:"))),
                .separator,
                system("Hide \(appName)", key: "h", #selector(NSApplication.hide(_:))),
                system(
                    "Hide Others", key: "h", modifiers: [.command, .option],
                    #selector(NSApplication.hideOtherApplications(_:))),
                system("Show All", #selector(NSApplication.unhideAllApplications(_:))),
                .separator,
                system("Quit \(appName)", key: "q", #selector(NSApplication.terminate(_:))),
            ])
    }

    private static var fileMenu: MenuSpec {
        MenuSpec(
            title: "File",
            items: [
                system("New", key: "n", #selector(NSDocumentController.newDocument(_:))),
                system("Open…", key: "o", #selector(NSDocumentController.openDocument(_:))),
                .openRecent,
                .separator,
                system("Close", key: "w", #selector(NSWindow.performClose(_:))),
                system("Save…", key: "s", #selector(NSDocument.save(_:))),
                system(
                    "Duplicate", key: "s", modifiers: [.command, .shift],
                    #selector(NSDocument.duplicate(_:))),
                system("Rename…", #selector(NSDocument.rename(_:))),
                system("Move To…", #selector(NSDocument.move(_:))),
                system("Revert To Saved", #selector(NSDocument.revertToSaved(_:))),
                .separator,
                later("Connect to Data…", .connectToData),
                .submenu(
                    "Export",
                    [
                        exportRow("PNG Image…", .exportPNG, .png),
                        exportRow("SVG Image…", .exportSVG, .svg),
                        exportRow("PDF…", .exportPDF, .pdf),
                        exportRow("Data as CSV…", .exportCSV, .csv),
                    ]),
                later("Share…", .share),
                .separator,
                later("Page Setup…", .pageSetup, key: "p", modifiers: [.command, .shift]),
                .command(
                    MenuCommand(
                        "Print…", id: .print, key: "p",
                        perform: { session in ExportCommands.print(session: session) },
                        isEnabled: { ExportCommands.canExport(.pdf, $0) })),
            ])
    }

    private static var editMenu: MenuSpec {
        // Undo and Redo go down the responder chain to the window's undo manager, which is the
        // document's. A text field being edited answers first with its own undo, as on the web, and
        // AppKit titles and enables the items from the manager of whoever answers.
        MenuSpec(
            title: "Edit",
            items: [
                .command(
                    MenuCommand(
                        "Undo", id: .undo, key: "z", action: Selector(("undo:")),
                        isEnabled: { $0.undoManager?.canUndo ?? false },
                        displayTitle: { $0.undoManager?.undoMenuItemTitle ?? "Undo" })),
                .command(
                    MenuCommand(
                        "Redo", id: .redo, key: "z", modifiers: [.command, .shift],
                        action: Selector(("redo:")),
                        isEnabled: { $0.undoManager?.canRedo ?? false },
                        displayTitle: { $0.undoManager?.redoMenuItemTitle ?? "Redo" })),
                .separator,
                system("Cut", key: "x", #selector(NSText.cut(_:))),
                system("Copy", key: "c", #selector(NSText.copy(_:))),
                system("Paste", key: "v", #selector(NSText.paste(_:))),
                system("Delete", #selector(NSText.delete(_:))),
                system("Select All", key: "a", #selector(NSText.selectAll(_:))),
                .separator,
                system(
                    "Find Field", key: "f", #selector(WorkbookWindowController.findField(_:))),
            ])
    }

    private static var dataMenu: MenuSpec {
        MenuSpec(
            title: "Data",
            items: [
                later("New Data Source…", .newDataSource),
                later("Refresh Data Source", .refreshDataSource, key: "r"),
                later("Edit Data Source…", .editDataSource),
            ])
    }

    private static var worksheetMenu: MenuSpec {
        MenuSpec(
            title: "Worksheet",
            items: [
                // The web uses ⌘M, which is Minimize on the Mac, so ⌥⌘N
                .command(
                    MenuCommand(
                        "New Worksheet", id: .newWorksheet, key: "n",
                        modifiers: [.command, .option], symbol: "plus.rectangle",
                        perform: { session in
                            let context = CommandContext(session: session)
                            guard let dataSourceId = context.dataSourceId else { return }
                            session.dispatch(addSheetCommand(dataSourceId: dataSourceId))
                        },
                        isEnabled: { $0.dataSourceId != nil })),
                // ⌘D, the web's key. Waits for the duplicate helper in DMSpec.
                later("Duplicate Sheet", .duplicateSheet, key: "d"),
                .command(
                    MenuCommand(
                        "Swap Rows and Columns", id: .swapRowsColumns, key: "w",
                        modifiers: [.command, .shift], symbol: "arrow.left.arrow.right",
                        perform: { session in
                            guard let sheetId = session.activeSheetId else { return }
                            session.dispatch(swapCommand(sheetId: sheetId))
                        },
                        isEnabled: { context in
                            guard let sheet = context.session?.activeSheet else { return false }
                            return !sheet.rows.isEmpty || !sheet.columns.isEmpty
                        })),
                .separator,
                later("Clear Sheet", .clearSheet),
            ])
    }

    private static var dashboardMenu: MenuSpec {
        MenuSpec(title: "Dashboard", items: [later("New Dashboard", .newDashboard)])
    }

    private static var storyMenu: MenuSpec {
        MenuSpec(title: "Story", items: [later("New Story", .newStory)])
    }

    private static var analysisMenu: MenuSpec {
        MenuSpec(
            title: "Analysis",
            items: [
                later("Aggregate Measures", .aggregateMeasures),
                .separator,
                later("Create Calculated Field…", .createCalculatedField),
                later("Create Parameter…", .createParameter),
            ])
    }

    private static var formatMenu: MenuSpec {
        MenuSpec(
            title: "Format",
            items: [
                later("Font…", .formatFont), later("Alignment…", .formatAlignment),
                later("Shading…", .formatShading), later("Borders…", .formatBorders),
                later("Lines…", .formatLines),
            ])
    }

    private static var viewMenu: MenuSpec {
        MenuSpec(
            title: "View",
            items: [
                system(
                    "Hide Data Pane", key: "s", modifiers: [.command, .control],
                    #selector(WorkbookWindowController.toggleDataPane(_:))),
                system(
                    "Hide Cards", key: "c", modifiers: [.command, .control, .shift],
                    #selector(WorkbookWindowController.toggleCards(_:))),
                .separator,
                later("Show Show Me", .showMe, key: "1"),
                later("Presentation Mode", .presentationMode, key: SpecialKey.f7, modifiers: []),
                .separator,
                system(
                    "Enter Full Screen", key: "f", modifiers: [.command, .control],
                    #selector(NSWindow.toggleFullScreen(_:))),
            ])
    }

    private static var windowMenu: MenuSpec {
        MenuSpec(
            title: "Window",
            items: [
                system("Minimize", key: "m", #selector(NSWindow.performMiniaturize(_:))),
                system("Zoom", #selector(NSWindow.performZoom(_:))),
                .separator,
                .command(
                    MenuCommand(
                        "Show Previous Sheet", id: .previousSheet, key: SpecialKey.leftArrow,
                        modifiers: [.command, .option],
                        perform: { session in
                            if let id = CommandContext(session: session).neighbour(-1) {
                                session.selectSheet(id)
                            }
                        },
                        isEnabled: { $0.neighbour(-1) != nil })),
                .command(
                    MenuCommand(
                        "Show Next Sheet", id: .nextSheet, key: SpecialKey.rightArrow,
                        modifiers: [.command, .option],
                        perform: { session in
                            if let id = CommandContext(session: session).neighbour(1) {
                                session.selectSheet(id)
                            }
                        },
                        isEnabled: { $0.neighbour(1) != nil })),
                .separator,
                system("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))),
            ])
    }

    private static var helpMenu: MenuSpec {
        MenuSpec(
            title: "Help",
            items: [system("\(appName) Help", key: "?", #selector(NSApplication.showHelp(_:)))])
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
        case .submenu(let title, let items):
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let submenu = NSMenu(title: title)
            for child in items { submenu.addItem(menuItem(child)) }
            item.submenu = submenu
            return item
        case .command(let command):
            return CommandTable.menuItem(command)
        }
    }
}
