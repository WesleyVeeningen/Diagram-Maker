import AppKit
import DMCore
import DMSession
import DMSpec
import SwiftUI

/// The editor window's content, on the design.md grid:
///
/// ```
/// ┌ data 236 ───┬ cards 196 ┬ Columns shelf ─────────────────────┐
/// │ source      │ Pages     ├ Rows shelf ────────────────────────┤
/// │ search      │ Filters   │ sheet                              │
/// │ DIMENSIONS  │ Marks     │                                    │
/// │ MEASURES    ├───────────┴────────────────────────────────────┤
/// │ PARAMETERS  │ sheet tabs 36                                  │
/// ├─────────────┴────────────────────────────────────────────────┤
/// │ status bar 28                                                │
/// └──────────────────────────────────────────────────────────────┘
/// ```
///
/// The web's top bar is the window toolbar. It is one SwiftUI tree, so a pill can be dragged
/// from the data pane to a shelf in one coordinate space with its ghost drawn above everything.
public struct ShellView: View {
    let controller: DragController
    @Bindable var layout: ShellLayout
    /// The filter dialog and the quick filter cards of this window
    @State private var filters: FilterEditor
    /// The Analytics pane's tab, drag and dialogs
    @State private var analytics: AnalyticsModel
    /// The data pane's dialogs, the calc editor, the parameter cards and drilling of this window
    @State private var dataPane: DataPaneEditor

    @State private var search = ""
    /// Files from Finder are over the window
    @State private var fileOver = false
    @FocusState private var searchFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(controller: DragController, layout: ShellLayout) {
        self.controller = controller
        self.layout = layout
        _filters = State(initialValue: FilterEditor(session: controller.session))
        _analytics = State(initialValue: AnalyticsModel(session: controller.session))
        _dataPane = State(initialValue: DataPaneEditor(session: controller.session))
    }

    private var session: any ShellSession { controller.session }

    public var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                if let dashboardEditor {
                    dashboardEditor
                } else {
                    sheetEditor
                }
            }
            StatusBar(session: session)
        }
        .background(Theme.canvas)
        .overlay { if fileOver { FileDropHalo() } }
        .dropDestination(for: URL.self) { urls, _ in
            // FileDrop/: workbooks open, a data file joins this workbook (#105)
            FileDrop.drop(urls, on: session)
        } isTargeted: { over in
            fileOver = over
        }
        .coordinateSpace(.shell)
        .overlay { DragLayer(controller: controller) }
        .overlay { AnalyticsDragLayer(analytics: analytics) }
        .environment(\.dragController, controller)
        .environment(\.filterEditor, filters)
        .sheet(
            item: Binding(
                get: { filters.dialog },
                set: { if $0 == nil, filters.dialog != nil { filters.cancelDialog() } })
        ) { _ in FilterDialog(editor: filters) }
        .dataPaneSheets(dataPane)
        .onAppear { controller.onFilterAdded = { [filters] id in filters.filterAdded(id) } }
        .onChange(of: session.workbook) { filters.workbookChanged() }
        .onChange(of: reduceMotion, initial: true) { _, reduce in controller.reduceMotion = reduce }
        .onChange(of: layout.searchFocusRequest) { _, _ in
            layout.dataPane.isCollapsed = false
            analytics.tab = .data
            searchFocused = true
        }
        .font(.ui())
    }

    /// The data pane, the cards, the shelves and the chart, with the tabs under them
    @ViewBuilder private var sheetEditor: some View {
        if !layout.dataPane.isCollapsed, let dataSource = session.activeDataSource {
            AnalyticsSidebar(analytics: analytics) {
                DataPane(
                    dataSource: dataSource, parameters: session.workbook.parameters,
                    search: $search, searchFocused: $searchFocused
                )
            }
            .frame(width: layout.dataPane.width)
            .transition(.move(edge: .leading).combined(with: .opacity))
        }
        PaneDivider(pane: $layout.dataPane)
        VStack(spacing: 0) {
            workArea
            SheetTabs(session: session)
        }
    }

    @ViewBuilder private var workArea: some View {
        if let sheet = session.activeSheet, let dataSource = session.activeDataSource {
            HStack(spacing: 0) {
                if !layout.cards.isCollapsed {
                    ScrollView {
                        VStack(spacing: 0) {
                            PagesCard(sheet: sheet, dataSource: dataSource)
                            Rule()
                            FiltersCard(sheet: sheet, dataSource: dataSource)
                            Rule()
                            MarksCard(sheet: sheet, dataSource: dataSource)
                        }
                    }
                    .frame(width: layout.cards.width)
                    .background(Theme.panel)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Pages, filters and marks")
                    .transition(.move(edge: .leading).combined(with: .opacity))
                }
                PaneDivider(pane: $layout.cards)
                VStack(spacing: 0) {
                    ShelfRow(shelf: .columns, sheet: sheet, dataSource: dataSource)
                    ShelfRow(shelf: .rows, sheet: sheet, dataSource: dataSource)
                    HStack(spacing: 0) {
                        ChartCanvas(session: session, sheet: sheet)
                            .analyticsDropArea(analytics)
                        if !sheet.filters.isEmpty {
                            QuickFilterColumn(editor: filters, sheet: sheet, dataSource: dataSource)
                        }
                        if !session.workbook.parameters.isEmpty {
                            ParameterControlColumn(
                                editor: dataPane, parameters: session.workbook.parameters)
                        }
                    }
                }
            }
        } else {
            OpenDataPrompt(status: session.dataStatus)
        }
    }
}

/// The hairline between two panes. Dragging it resizes the pane on its left, past the minimum
/// collapses it, like a Mac sidebar divider.
struct PaneDivider: View {
    @Binding var pane: PaneSize
    @State private var startWidth: CGFloat?

    var body: some View {
        Rule(vertical: true)
            .overlay {
                Color.clear
                    .frame(width: 7)
                    .contentShape(Rectangle())
                    .pointerStyle(.frameResize(position: .trailing))
                    .gesture(
                        DragGesture(minimumDistance: 1, coordinateSpace: .global)
                            .onChanged { value in
                                let start = startWidth ?? pane.shownWidth
                                startWidth = start
                                withoutAnimation { pane.drag(to: start + value.translation.width) }
                            }
                            .onEnded { _ in startWidth = nil }
                    )
            }
            .accessibilityHidden(true)
    }
}

/// A new, empty workbook: open a data file, from the menu, the button or by dropping it
struct OpenDataPrompt: View {
    let status: DataStatus

    var body: some View {
        VStack(spacing: Tokens.space[5]) {
            switch status {
            case .loading(let fileName):
                ProgressView().controlSize(.small)
                Text("Opening \(fileName)…")
                    .font(.ui(Tokens.FontSize.md))
                    .foregroundStyle(Theme.ink2)
            case .idle, .failed:
                Image(systemName: "tablecells")
                    .font(.system(size: 28, weight: .light))
                    .foregroundStyle(Theme.ink3)
                Text("Open a data file to start")
                    .font(.ui(Tokens.FontSize.lg, weight: .semibold))
                    .foregroundStyle(Theme.ink1)
                Text("CSV, Parquet or JSON. Drop it on this window, or choose it.")
                    .font(.ui(Tokens.FontSize.md))
                    .foregroundStyle(Theme.ink2)
                Button("Open…") {
                    NSApp.sendAction(
                        #selector(NSDocumentController.openDocument(_:)), to: nil, from: nil)
                }
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                if case .failed(let fileName, let message) = status {
                    Label("\(fileName): \(message)", systemImage: "exclamationmark.triangle")
                        .font(.ui(Tokens.FontSize.sm))
                        .foregroundStyle(Theme.statusCritical)
                        .frame(maxWidth: 420)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.canvas)
    }
}

/// Files from Finder held over the window: the accent hairline round the whole window says a
/// drop opens them. No motion, it follows the pointer in and out.
struct FileDropHalo: View {
    var body: some View {
        RoundedRectangle(cornerRadius: Tokens.Radius.panel, style: .continuous)
            .strokeBorder(Theme.accentStrong, lineWidth: 2)
            .background(Theme.accentWash.opacity(0.35))
            .padding(Tokens.space[2])
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// The sheet without a chart: in a session with no engine (the sample workbook's fake) the
/// sheet shows its name and what is on its shelves.
struct SheetCanvas: View {
    let sheet: Sheet

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[3]) {
            Text(sheet.name.string)
                .font(.ui(Tokens.FontSize.xl, weight: .semibold))
                .foregroundStyle(Theme.ink1)
            Spacer()
            HStack {
                Spacer()
                VStack(spacing: Tokens.space[4]) {
                    Image(systemName: "chart.bar.xaxis")
                        .font(.system(size: 28, weight: .light))
                        .foregroundStyle(Theme.ink3)
                    Text(
                        sheet.rows.isEmpty && sheet.columns.isEmpty
                            ? "Drag fields to Columns and Rows to build a view"
                            : "The chart draws here once the data engine is connected"
                    )
                    .font(.ui(Tokens.FontSize.md))
                    .foregroundStyle(Theme.ink3)
                    .multilineTextAlignment(.center)
                }
                Spacer()
            }
            Spacer()
        }
        .padding(Tokens.space[7])
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.canvas)
    }
}

/// One tab per sheet and dashboard in tab order, then New Dashboard. Stories get their tabs with
/// their issue.
struct SheetTabs: View {
    let session: any ShellSession

    var body: some View {
        HStack(spacing: 0) {
            ForEach(session.workbook.order, id: \.self) { id in
                if let sheet = findSheet(session.workbook, id) {
                    SheetTab(
                        name: sheet.name.string,
                        isActive: id == session.activeSheetId && session.activeDashboardId == nil
                    ) {
                        withoutAnimation { session.selectSheet(id) }
                    }
                } else if let dashboard = session.workbook.dashboards.first(where: { $0.id == id })
                {
                    DashboardTab(session: session, dashboard: dashboard)
                }
            }
            NewDashboardButton(session: session)
            Spacer()
        }
        .frame(height: Tokens.Layout.tabBarHeight)
        .background(Theme.app)
        .overlay(alignment: .top) { Rule() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sheets")
    }
}

struct SheetTab: View {
    let name: String
    let isActive: Bool
    var symbol = "chart.bar"
    let select: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: select) {
            HStack(spacing: Tokens.space[3]) {
                Image(systemName: symbol)
                    .font(.system(size: 11))
                    .foregroundStyle(isActive ? Theme.accentStrong : Theme.ink3)
                Text(name)
                    .font(.ui(Tokens.FontSize.md, weight: isActive ? .medium : .regular))
                    .foregroundStyle(isActive ? Theme.ink1 : Theme.ink2)
            }
            .padding(.horizontal, Tokens.space[5])
            .frame(maxHeight: .infinity)
            .background(isActive ? Theme.canvas : isHovered ? Theme.hover : .clear)
            .overlay(alignment: .top) {
                if isActive { Theme.accentStrong.frame(height: 2) }
            }
            .overlay(alignment: .trailing) { Rule(vertical: true) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .accessibilityAddTraits(isActive ? [.isSelected] : [])
    }
}

/// What is on the shelves, the last change and the data source
struct StatusBar: View {
    let session: any ShellSession

    var body: some View {
        HStack(spacing: Tokens.space[6]) {
            if let sheet = session.activeSheet {
                Text(
                    "\(Text("\(sheet.rows.count)").fontWeight(.semibold)) on rows by \(Text("\(sheet.columns.count)").fontWeight(.semibold)) on columns"
                )
                Text(sheet.filters.count == 1 ? "1 filter" : "\(sheet.filters.count) filters")
            }
            Text(session.lastChange ?? "")
                .accessibilityAddTraits(.updatesFrequently)
            Spacer()
            if let dataSource = session.activeDataSource {
                Label {
                    Text(dataSourceLine(dataSource))
                } icon: {
                    Image(systemName: "checkmark.circle").foregroundStyle(Theme.statusGood)
                }
            }
        }
        .font(.ui(Tokens.FontSize.xs))
        .monospacedDigit()
        .foregroundStyle(Theme.ink2)
        .padding(.horizontal, Tokens.space[5])
        .frame(height: Tokens.Layout.statusBarHeight)
        .background(Theme.app)
        .overlay(alignment: .top) { Rule() }
    }

    private func dataSourceLine(_ dataSource: DataSource) -> String {
        switch dataSource.connection {
        case .file(let file): "\(dataSource.name.string) · \(file.fileName.string)"
        default: "\(dataSource.name.string) · server"
        }
    }
}
