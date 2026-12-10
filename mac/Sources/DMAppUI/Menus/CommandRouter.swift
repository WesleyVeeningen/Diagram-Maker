import AppKit
import DMSession
import SwiftUI

/// Where an action came from. An action started from the keyboard never animates (`design.md`);
/// neither does anything while Reduce Motion is on.
public enum ActionOrigin: Equatable, Sendable {
    case keyboard
    case pointer

    public init(eventType: NSEvent.EventType?) {
        self = eventType == .keyDown ? .keyboard : .pointer
    }

    /// The origin of the event being handled right now
    @MainActor public static var current: ActionOrigin {
        ActionOrigin(eventType: NSApp?.currentEvent?.type)
    }

    public func animates(reduceMotion: Bool) -> Bool {
        self == .pointer && !reduceMotion
    }

    @MainActor public var animates: Bool {
        animates(reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }
}

/// The target of every row that acts on the session: menu items, toolbar items and context menu
/// items all send `perform(_:)` here, and it finds the row by the command id they carry. It
/// validates against the document in front, so the enabled rule lives in the table only.
@MainActor
public final class CommandRouter: NSObject, NSMenuItemValidation, NSToolbarItemValidation {
    public static let shared = CommandRouter()

    /// The document in front, for as long as there is one
    public var context: CommandContext {
        let document = NSDocumentController.shared.currentDocument as? WorkbookDocument
        return CommandContext(session: document?.session)
    }

    @objc public func perform(_ sender: Any?) {
        guard let command = Self.command(for: sender), let session = context.session else { return }
        run(command, on: session, origin: .current)
    }

    /// Runs a row's action. A keyboard action changes at once.
    public func run(_ command: MenuCommand, on session: WorkbookSession, origin: ActionOrigin) {
        guard let perform = command.perform, command.isEnabled(CommandContext(session: session))
        else { return }
        if origin.animates {
            perform(session)
        } else {
            withoutAnimation { perform(session) }
        }
    }

    public func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        guard let command = Self.command(for: menuItem) else { return false }
        let context = context
        menuItem.title = command.displayTitle(context)
        return command.isEnabled(context)
    }

    public func validateToolbarItem(_ item: NSToolbarItem) -> Bool {
        guard let command = Self.command(for: item) else { return false }
        return command.isEnabled(context)
    }

    private static func command(for sender: Any?) -> MenuCommand? {
        let raw: String?
        switch sender {
        case let item as NSMenuItem: raw = item.representedObject as? String
        case let item as NSToolbarItem: raw = item.itemIdentifier.rawValue
        default: raw = nil
        }
        return raw.flatMap(CommandID.init(rawValue:)).flatMap(CommandTable.row)
    }
}
