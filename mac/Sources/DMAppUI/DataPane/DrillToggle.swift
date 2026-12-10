import DMCalc
import DMCore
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
