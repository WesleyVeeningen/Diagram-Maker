import DMCore
import DMRender
import DMSession
import DMSpec
import SwiftUI

/// The sheet area: the chart, or what to do next when there is nothing to draw yet
struct ChartCanvas: View {
    let session: any ShellSession
    let sheet: Sheet

    var body: some View {
        ZStack {
            if let view = session.chart(for: sheet.id) {
                ChartRepresentable(sheetView: view) { viewport in
                    session.setViewport(viewport, for: sheet.id)
                }
                .accessibilityLabel(sheet.name.string)
                ChartStatus(view: view, sheet: sheet)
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
    let onViewport: (Viewport) -> Void

    func makeNSView(context: Context) -> ChartView {
        let view = ChartView(frame: .zero)
        view.onViewport = onViewport
        view.sheetView = sheetView
        return view
    }

    func updateNSView(_ view: ChartView, context: Context) {
        view.onViewport = onViewport
        view.sheetView = sheetView
    }
}

/// Over the chart: the empty-shelves hint, a failure, or a quiet "Loading" while a query that
/// takes a while runs. The last good chart stays underneath all of them.
struct ChartStatus: View {
    let view: SheetView
    let sheet: Sheet

    var body: some View {
        switch view.phase {
        case .idle where view.scene == nil:
            hint(
                sheet.rows.isEmpty && sheet.columns.isEmpty
                    ? "Drag fields to Columns and Rows to build a view" : "Nothing to show")
        case .failed(let message):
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
        default:
            EmptyView()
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
