import DMCore
import DMDashboard
import DMSession
import DMSpec
import SwiftUI

// Dashboards in the shell: their tabs, the New Dashboard button, and the editor in place of the
// sheet editor while a dashboard tab is active. A session with no engine (the sample's fake) has
// no dashboards to show.

extension ShellSession {
    /// The dashboard on screen, when this session can show one
    var activeDashboardId: Id? { (self as? WorkbookSession)?.activeDashboardId }
}

extension ShellView {
    /// The dashboard editor, while a dashboard tab is active
    var dashboardEditor: DashboardEditorView? {
        guard let session = controller.session as? WorkbookSession,
            let id = session.activeDashboardId
        else { return nil }
        return DashboardEditorView(session: session, dashboardId: id, pane: $layout.dataPane)
    }
}

/// A dashboard's tab
struct DashboardTab: View {
    let session: any ShellSession
    let dashboard: Dashboard

    var body: some View {
        SheetTab(
            name: dashboard.name.string, isActive: session.activeDashboardId == dashboard.id,
            symbol: "rectangle.3.group"
        ) {
            withoutAnimation { (session as? WorkbookSession)?.selectDashboard(dashboard.id) }
        }
    }
}

/// The button after the tabs that adds a dashboard and shows it
struct NewDashboardButton: View {
    let session: any ShellSession
    @State private var hovered = false

    var body: some View {
        if let live = session as? WorkbookSession, !live.workbook.sheets.isEmpty {
            Button {
                withoutAnimation { _ = live.newDashboard() }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 11))
                    .foregroundStyle(hovered ? Theme.ink1 : Theme.ink3)
                    .frame(width: 32)
                    .frame(maxHeight: .infinity)
                    .background(hovered ? Theme.hover : .clear)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovered = $0 }
            .help("New Dashboard")
            .accessibilityLabel("New Dashboard")
        }
    }
}
