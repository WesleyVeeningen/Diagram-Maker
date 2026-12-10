import DMCore
import DMRender
import DMSession
import DMSpec
import SwiftUI

/// The sheet area: the chart and its legends, or what to do next when there is nothing to draw
struct ChartCanvas: View {
    let session: any ShellSession
    let sheet: Sheet
    /// Marks a legend entry points at
    @State private var highlight: [MarkKey] = []

    var body: some View {
        ZStack {
            if let view = session.chart(for: sheet.id) {
                HStack(alignment: .top, spacing: Tokens.space[6]) {
                    ZStack {
                        ChartRepresentable(
                            sheetView: view, highlight: highlight,
                            headerMenu: { [session] in headerDrillMenu(session, key: $0) }
                        ) { viewport in
                            session.setViewport(viewport, for: sheet.id)
                        }
                        .accessibilityLabel(sheet.name.string)
                        ChartStatus(view: view, sheet: sheet, dataStatus: session.dataStatus)
                    }
                    if let scene = view.scene, !scene.legends.isEmpty {
                        ChartLegendView(scene: scene) { highlight = $0 }
                            .padding(.vertical, Tokens.space[6])
                            .padding(.trailing, Tokens.space[6])
                            // Arrives with the chart's crossfade after a shelf change
                            .transition(.opacity.animation(.easeOutToken()))
                    }
                }
                .onChange(of: view.contentRevision) { highlight = [] }
            } else {
                SheetCanvas(sheet: sheet)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.canvas)
    }
}

/// Hosts the AppKit chart in the SwiftUI shell
struct ChartRepresentable: NSViewRepresentable {
    let sheetView: SheetView
    var highlight: [MarkKey] = []
    var headerMenu: ((HeaderKey) -> NSMenu?)? = nil
    let onViewport: (Viewport) -> Void

    func makeNSView(context: Context) -> ChartView {
        let view = ChartView(frame: .zero)
        view.onViewport = onViewport
        view.headerMenu = headerMenu
        view.sheetView = sheetView
        view.highlight = highlight
        return view
    }

    func updateNSView(_ view: ChartView, context: Context) {
        view.onViewport = onViewport
        view.headerMenu = headerMenu
        view.sheetView = sheetView
        view.highlight = highlight
    }
}

/// Over the chart: the empty-shelves hint or a failure, the sheet's own or a data file that
/// didn't open. The last good chart stays underneath both.
struct ChartStatus: View {
    let view: SheetView
    let sheet: Sheet
    let dataStatus: DataStatus

    /// A data file that didn't open says so first: it is why the sheet can't draw
    private var failure: String? {
        if case .failed(let fileName, let message) = dataStatus { return "\(fileName): \(message)" }
        if case .failed(let message) = view.phase { return message }
        return nil
    }

    var body: some View {
        if let message = failure {
            VStack {
                Spacer()
                Label(message, systemImage: "exclamationmark.triangle")
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink1)
                    .padding(.horizontal, Tokens.space[5])
                    .padding(.vertical, Tokens.space[3])
                    .background(
                        RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                            .fill(Theme.raised)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                            .strokeBorder(Theme.ruleStrong, lineWidth: 1)
                    )
                    .padding(Tokens.space[6])
            }
            .accessibilityElement(children: .combine)
        } else if view.phase == .idle, view.scene == nil {
            hint(
                sheet.rows.isEmpty && sheet.columns.isEmpty
                    ? "Drag fields to Columns and Rows to build a view" : "Nothing to show")
        }
    }

    private func hint(_ text: String) -> some View {
        VStack(spacing: Tokens.space[4]) {
            Image(systemName: "chart.bar.xaxis")
                .font(.system(size: 28, weight: .light))
                .foregroundStyle(Theme.ink3)
            Text(text)
                .font(.ui(Tokens.FontSize.md))
                .foregroundStyle(Theme.ink3)
                .multilineTextAlignment(.center)
        }
    }
}
