import AppKit
import DMCalc
import DMCompiler
import DMCore
import DMRender
import DMSession
import DMSpec
import SwiftUI

// The + / − on a discrete dimension pill that has a next level (port of
// src/ui/data-pane/DrillToggle.tsx): + drills down (adds the next level of its hierarchy, or the
// next date part), − drills up (takes the deeper levels away). One click is one undo step. No
// motion: the pill next to it changes when the view recompiles.

/// A small round button; it shows nothing when the pill can't drill
struct DrillToggle: View {
    let control: DrillControl
    let title: String
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            Image(systemName: control == .down ? "plus" : "minus")
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(isHovered ? Theme.ink1 : Theme.ink2)
                .frame(width: 14, height: 14)
                .background(
                    Circle().fill(isHovered ? Theme.hover : Theme.sunken)
                )
                .overlay(Circle().strokeBorder(Theme.ruleStrong, lineWidth: 1))
                .contentShape(Circle())
        }
        .buttonStyle(PressScaleStyle())
        .onHover { isHovered = $0 }
        .help(control == .down ? "Drill down" : "Drill up")
        .accessibilityLabel(control == .down ? "Drill down on \(title)" : "Drill up on \(title)")
    }
}

/// Press feedback on pointer-down: a slight scale, quick on the way back
private struct PressScaleStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(.easeOutToken(0.1), value: configuration.isPressed)
    }
}

extension View {
    /// Puts the drill toggle before a pill on the sheet on screen, when the pill can drill
    func drillToggle(pillId: Id, title: String) -> some View {
        modifier(DrillToggleModifier(pillId: pillId, title: title))
    }
}

private struct DrillToggleModifier: ViewModifier {
    let pillId: Id
    let title: String
    @Environment(\.dataPaneEditor) private var editor

    func body(content: Content) -> some View {
        if let editor, let sheetId = editor.session.activeSheetId,
            let control = drillControl(editor.session.workbook, sheetId: sheetId, pillId: pillId)
        {
            HStack(spacing: Tokens.space[2]) {
                DrillToggle(control: control, title: title) {
                    editor.drill(pillId: pillId, title: title)
                }
                content
            }
        } else {
            content
        }
    }
}

// MARK: Drilling from a chart header

/// The pill whose headers a chart header belongs to. A shelf's header levels are its discrete
/// pills in order (the compiler's `planShelf`), and a header's path holds one member per level
/// down to its own, so the header at depth n (0 = outermost) belongs to the n-th discrete pill.
public func headerPill(_ sheet: Sheet, _ dataSource: DataSource, side: HeaderKey.Side, depth: Int)
    -> Id?
{
    let discrete = sheet.pills(on: side == .row ? .rows : .columns).filter {
        resolvePill($0, dataSource)?.kind == .discrete
    }
    return discrete.indices.contains(depth) ? discrete[depth].id : nil
}

/// The header's right-click menu: Drill Down or Drill Up, as the pill's + / − would. `nil` when
/// the header's field has nowhere to drill.
func headerDrillMenu(_ session: any ShellSession, key: HeaderKey) -> NSMenu? {
    headerDrillMenu(session, side: key.axis, depth: key.path.count - 1)
}

func headerDrillMenu(_ session: any ShellSession, side: HeaderKey.Side, depth: Int) -> NSMenu? {
    guard let sheet = session.activeSheet, let dataSource = session.activeDataSource,
        let pillId = headerPill(sheet, dataSource, side: side, depth: depth),
        let pill = sheet.pills(on: side == .row ? .rows : .columns).first(where: {
            $0.id == pillId
        }),
        let resolved = resolvePill(pill, dataSource),
        let (control, command) = drillCommand(
            session.workbook, sheetId: sheet.id, pillId: pillId,
            title: pillCaption(resolved, aggregate: false))
    else { return nil }
    let menu = NSMenu()
    let action = MenuAction { session.dispatch(command) }
    let item = NSMenuItem(
        title: control == .down ? "Drill Down" : "Drill Up", action: #selector(MenuAction.run),
        keyEquivalent: "")
    item.target = action
    // The item holds its target, which a menu item doesn't retain on its own
    item.representedObject = action
    menu.addItem(item)
    return menu
}

/// The target of a menu item that runs a closure
final class MenuAction: NSObject {
    private let body: () -> Void

    init(_ body: @escaping () -> Void) {
        self.body = body
    }

    @objc func run() { body() }
}
