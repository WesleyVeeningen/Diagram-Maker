import DMCore
import DMSpec
import SwiftUI

// The edit dialog of an analytics item and the one for Totals (port of
// src/ui/analytics/ItemDialog.tsx), as window sheets. The draft is edited in place and applied
// as one command on OK, so a whole edit is one undo step; Cancel and Escape write nothing.
// The sheet is the system's, so it comes and goes with the system's motion.

/// Picks the dialog for what is being edited, from the sheet on screen
struct AnalyticsDialogHost: View {
    let analytics: AnalyticsModel
    let editing: AnalyticsModel.Editing

    var body: some View {
        let session = analytics.session
        if let sheet = session.activeSheet {
            let dataSource = session.activeDataSource
            switch editing {
            case .item(let id):
                if let item = sheet.analytics.first(where: { $0.id == id }) {
                    AnalyticsItemDialog(
                        item: item, sheet: sheet, dataSource: dataSource,
                        parameters: session.workbook.parameters,
                        apply: { edited in
                            session.dispatch(
                                updateItemCommand(
                                    sheetId: sheet.id, item: edited, label: itemLabel(edited)))
                            analytics.editing = nil
                        },
                        cancel: { analytics.editing = nil })
                }
            case .totals:
                AnalyticsTotalsDialog(
                    totals: sheet.totals,
                    subtotals: (sheet.rows + sheet.columns).contains { $0.subtotals == true },
                    canSubtotal: dataSource.map { !subtotalPills(sheet, $0).isEmpty } ?? false,
                    apply: { totals, subtotals in
                        session.dispatch(
                            editTotalsCommand(
                                sheet: sheet, totals: totals, subtotals: subtotals,
                                subtotalPills: dataSource.map { subtotalPills(sheet, $0) } ?? []))
                        analytics.editing = nil
                    },
                    cancel: { analytics.editing = nil })
            }
        }
    }
}

// MARK: Pure helpers

/// "60, 80" → [60, 80]; nil when a part isn't a number or there are none
func parseNumberList(_ text: String) -> [Double]? {
    let parts = text.split(whereSeparator: { $0 == "," || $0 == ";" || $0.isWhitespace })
    let numbers = parts.compactMap { Double($0) }
    guard !numbers.isEmpty, numbers.count == parts.count, numbers.allSatisfy(\.isFinite) else {
        return nil
    }
    return numbers
}

/// 25 as "25", 0.5 as "0.5"
func formatNumber(_ value: Double) -> String {
    if value.rounded() == value, abs(value) < 1e15 { return String(Int(value)) }
    return String(value)
}

/// What is wrong with a draft, in words, or nil when OK can write it
func analyticsDraftProblem(_ item: AnalyticsItem) -> String? {
    if case .distributionBand(let band) = item {
        switch band.distribution {
        case .percentiles(let values) where values.contains(where: { $0 < 0 || $0 > 100 }):
            return "Percentiles go from 0 to 100"
        case .quantiles(let tiles) where !(3...10).contains(tiles):
            return "Quantiles go from 3 to 10 tiles"
        default: break
        }
    }
    if case .trendLine(let trend) = item, case .polynomial(let degree) = trend.model,
        !(2...8).contains(degree)
    {
        return "A polynomial's degree goes from 2 to 8"
    }
    if case .referenceLine(let line) = item, let confidence = line.confidence,
        !(confidence > 0 && confidence < 1)
    {
        return "Pick a confidence level"
    }
    // The spec's own rules have the last word
    guard (try? AnalyticsItem(json: item.json, path: .root)) != nil else {
        return "Check the values"
    }
    return nil
}

/// A line's confidence interval only goes with an average or a median
private func takesConfidence(_ value: AnalyticsValue) -> Bool {
    if case .measure(let measure) = value { return [.avg, .median].contains(measure.computation) }
    return false
}

// MARK: The item dialog

struct AnalyticsItemDialog: View {
    let original: AnalyticsItem
    /// The axis pill's caption, like "SUM(Sales)"
    let caption: String?
    /// The axis measure a computed value starts from
    let measure: MeasureValue
    /// Number parameters, the ones a line can follow
    let parameters: [Parameter]
    let apply: (AnalyticsItem) -> Void
    let cancel: () -> Void

    @State private var draft: AnalyticsItem
    /// Fields whose text isn't a valid number or list yet
    @State private var invalid: Set<String> = []
    @State private var error: String?

    static let width: CGFloat = 460

    init(
        item: AnalyticsItem, sheet: Sheet, dataSource: DataSource?, parameters: [Parameter],
        apply: @escaping (AnalyticsItem) -> Void, cancel: @escaping () -> Void
    ) {
        original = item
        let pill = item.placement.flatMap { placement in
            (sheet.rows + sheet.columns).first { $0.id == placement.axisPillId }
        }
        caption = pill.map { pill in pillCaptions(sheet, dataSource)[pill.id] ?? pill.field.string }
        let aggregation =
            pill.flatMap { pill in
                pill.aggregation ?? dataSource.flatMap { resolvePill(pill, $0)?.aggregation }
            } ?? .sum
        measure = MeasureValue(
            field: pill?.field ?? "", aggregation: aggregation, computation: .avg)
        self.parameters = parameters.filter { $0.dataType == .integer || $0.dataType == .float }
        self.apply = apply
        self.cancel = cancel
        _draft = State(initialValue: item)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[5]) {
            HStack(alignment: .firstTextBaseline, spacing: Tokens.space[3]) {
                Text(itemLabel(draft))
                    .font(.ui(Tokens.FontSize.lg, weight: .semibold))
                    .foregroundStyle(Theme.ink1)
                if let caption {
                    Text(caption)
                        .font(.ui(Tokens.FontSize.lg))
                        .foregroundStyle(Theme.ink2)
                }
            }
            .accessibilityAddTraits(.isHeader)
            fields
            Spacer(minLength: 0)
            DialogFooter(error: error, ok: ok, cancel: cancel)
        }
        .padding(Tokens.space[7])
        .frame(width: Self.width, alignment: .topLeading)
        .frame(minHeight: 300)
        .background(Theme.panel)
        .font(.ui())
        .onChange(of: draft) { error = nil }
        .onChange(of: invalid) { error = nil }
    }

    private func ok() {
        guard invalid.isEmpty else {
            error = "Enter numbers, separated by commas"
            return
        }
        var edited = draft
        if case .referenceLine(var line) = edited, !takesConfidence(line.value) {
            line.confidence = nil
            edited = .referenceLine(line)
        }
        if let problem = analyticsDraftProblem(edited) {
            error = problem
            return
        }
        apply(edited)
    }

    private func flag(_ key: String) -> Binding<Bool> {
        Binding(
            get: { invalid.contains(key) },
            set: { isInvalid in
                if isInvalid { invalid.insert(key) } else { invalid.remove(key) }
            })
    }

    @ViewBuilder private var fields: some View {
        switch draft {
        case .referenceLine(let line):
            let line = binding(line) { .referenceLine($0) }
            ScopeField(scope: line.placement.scope)
            ValueField(
                title: "Value", value: line.value, measure: measure, parameters: parameters,
                invalid: flag("value"))
            LabelField(label: line.label)
            if takesConfidence(line.wrappedValue.value) {
                Labeled("Confidence interval") {
                    Picker("Confidence interval", selection: line.confidence) {
                        Text("None").tag(Double?.none)
                        Text("90%").tag(Double?.some(0.9))
                        Text("95%").tag(Double?.some(0.95))
                        Text("99%").tag(Double?.some(0.99))
                    }
                    .labelsHidden()
                    .fixedSize()
                }
            }
            CustomLabelNote(label: line.wrappedValue.label)
        case .referenceBand(let band):
            let band = binding(band) { .referenceBand($0) }
            ScopeField(scope: band.placement.scope)
            ValueField(
                title: "Band from", value: band.from, measure: measure, parameters: parameters,
                invalid: flag("from"))
            ValueField(
                title: "Band to", value: band.to, measure: measure, parameters: parameters,
                invalid: flag("to"))
            LabelField(label: band.label)
            CustomLabelNote(label: band.wrappedValue.label)
        case .distributionBand(let band):
            let band = binding(band) { .distributionBand($0) }
            ScopeField(scope: band.placement.scope)
            DistributionField(
                distribution: band.distribution, measure: measure, parameters: parameters,
                invalid: flag("list"), invalidOf: flag("of"))
            Toggle("Symmetric shading, darkest in the middle", isOn: band.symmetric)
            LabelField(label: band.label)
            CustomLabelNote(label: band.wrappedValue.label)
        case .trendLine(let trend):
            TrendFields(trend: binding(trend) { .trendLine($0) })
        case .boxPlot, .forecast, .cluster:
            EmptyView()
        }
    }

    /// A binding to the payload of the draft's case
    private func binding<Value>(_ current: Value, _ wrap: @escaping (Value) -> AnalyticsItem)
        -> Binding<Value>
    {
        Binding(get: { current }, set: { draft = wrap($0) })
    }
}

/// A caption over a control
private struct Labeled<Content: View>: View {
    let title: String
    let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[2]) {
            Text(title)
                .font(.ui(Tokens.FontSize.xs, weight: .medium))
                .foregroundStyle(Theme.ink2)
            content
        }
    }
}

private struct ScopeField: View {
    @Binding var scope: AnalyticsScope

    var body: some View {
        Labeled("Scope") {
            Picker("Scope", selection: $scope) {
                ForEach(AnalyticsScope.allCases, id: \.self) { scope in
                    Text(scope.label).tag(scope)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
        }
    }
}

/// A value: a computation on the axis measure, a constant, or a parameter
private struct ValueField: View {
    let title: String
    @Binding var value: AnalyticsValue
    let measure: MeasureValue
    let parameters: [Parameter]
    @Binding var invalid: Bool

    @State private var text: String

    private enum Choice: Hashable {
        case computation(Computation)
        case constant
        case parameter
    }

    init(
        title: String, value: Binding<AnalyticsValue>, measure: MeasureValue,
        parameters: [Parameter], invalid: Binding<Bool>
    ) {
        self.title = title
        _value = value
        self.measure = measure
        self.parameters = parameters
        _invalid = invalid
        if case .constant(let number) = value.wrappedValue {
            _text = State(initialValue: formatNumber(number))
        } else {
            _text = State(initialValue: "")
        }
    }

    private var choice: Binding<Choice> {
        Binding(
            get: {
                switch value {
                case .measure(let measure): .computation(measure.computation)
                case .constant: .constant
                case .parameter: .parameter
                }
            },
            set: { choice in
                switch choice {
                case .constant:
                    value = .constant(Double(text) ?? 0)
                    if text.isEmpty { text = "0" }
                case .parameter:
                    if let first = parameters.first { value = .parameter(first.id) }
                case .computation(let computation):
                    var base = measure
                    if case .measure(let current) = value { base = current }
                    base.computation = computation
                    value = .measure(base)
                }
                if choice != .constant { invalid = false }
            })
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: Tokens.space[4]) {
            Labeled(title) {
                Picker(title, selection: choice) {
                    ForEach(Computation.allCases, id: \.self) { computation in
                        Text(computation.label).tag(Choice.computation(computation))
                    }
                    Divider()
                    Text("Constant").tag(Choice.constant)
                    if !parameters.isEmpty { Text("Parameter").tag(Choice.parameter) }
                }
                .labelsHidden()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                switch value {
                case .constant:
                    Labeled("Value") {
                        TextField("Value", text: $text)
                            .textFieldStyle(.roundedBorder)
                            .labelsHidden()
                            .onChange(of: text) { _, text in
                                let number = Double(text.trimmingCharacters(in: .whitespaces))
                                invalid = number == nil || number?.isFinite != true
                                if let number, number.isFinite { value = .constant(number) }
                            }
                    }
                case .parameter(let id):
                    Labeled("Parameter") {
                        Picker(
                            "Parameter",
                            selection: Binding(get: { id }, set: { value = .parameter($0) })
                        ) {
                            ForEach(parameters, id: \.id) { parameter in
                                Text(parameter.name.string).tag(parameter.id)
                            }
                        }
                        .labelsHidden()
                    }
                case .measure:
                    Color.clear.frame(height: 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct LabelField: View {
    @Binding var label: AnalyticsLabel

    private enum Mode: String, CaseIterable, Hashable {
        case none = "None"
        case value = "Value"
        case computation = "Computation"
        case custom = "Custom"
    }

    var body: some View {
        let mode = Binding<Mode>(
            get: {
                switch label {
                case .none: .none
                case .value: .value
                case .computation: .computation
                case .custom: .custom
                }
            },
            set: { mode in
                switch mode {
                case .none: label = .none
                case .value: label = .value
                case .computation: label = .computation
                case .custom: label = .custom(text: "<Computation>: <Value>")
                }
            })
        HStack(alignment: .bottom, spacing: Tokens.space[4]) {
            Labeled("Label") {
                Picker("Label", selection: mode) {
                    ForEach(Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .labelsHidden()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                if case .custom(let text) = label {
                    Labeled("Text") {
                        TextField(
                            "Text",
                            text: Binding(
                                get: { text.string }, set: { label = .custom(text: JSString($0)) })
                        )
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                    }
                } else {
                    Color.clear.frame(height: 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct CustomLabelNote: View {
    let label: AnalyticsLabel

    var body: some View {
        if case .custom = label {
            Text("<Value> and <Computation> are replaced by the line’s value and what it computes.")
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(Theme.ink3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Percentages of a value, percentiles, quantiles or standard deviations
private struct DistributionField: View {
    @Binding var distribution: Distribution
    let measure: MeasureValue
    let parameters: [Parameter]
    @Binding var invalid: Bool
    @Binding var invalidOf: Bool

    @State private var text: String

    private enum Kind: String, CaseIterable, Hashable {
        case percentages = "Percentages"
        case percentiles = "Percentiles"
        case quantiles = "Quantiles"
        case stdDev = "Standard deviation"
    }

    init(
        distribution: Binding<Distribution>, measure: MeasureValue, parameters: [Parameter],
        invalid: Binding<Bool>, invalidOf: Binding<Bool>
    ) {
        _distribution = distribution
        self.measure = measure
        self.parameters = parameters
        _invalid = invalid
        _invalidOf = invalidOf
        _text = State(initialValue: Self.listText(distribution.wrappedValue))
    }

    private static func listText(_ distribution: Distribution) -> String {
        switch distribution {
        case .percentages(let values, _), .percentiles(let values):
            values.map(formatNumber).joined(separator: ", ")
        case .stdDev(let factors, _): factors.map(formatNumber).joined(separator: ", ")
        case .quantiles: ""
        }
    }

    private var kind: Binding<Kind> {
        Binding(
            get: {
                switch distribution {
                case .percentages: .percentages
                case .percentiles: .percentiles
                case .quantiles: .quantiles
                case .stdDev: .stdDev
                }
            },
            set: { kind in
                var of = measure
                of.computation = .avg
                let next: Distribution =
                    switch kind {
                    case .percentages: .percentages(values: [60, 80], of: .measure(of))
                    case .percentiles: .percentiles(values: [25, 75])
                    case .quantiles: .quantiles(tiles: 4)
                    case .stdDev: .stdDev(factors: [-1, 1], sample: true)
                    }
                text = Self.listText(next)
                invalid = false
                invalidOf = false
                distribution = next
            })
    }

    private var listTitle: String {
        switch distribution {
        case .percentages: "Percentages"
        case .percentiles: "Percentiles"
        default: "Factors"
        }
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: Tokens.space[4]) {
            Labeled("Computation") {
                Picker("Computation", selection: kind) {
                    ForEach(Kind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .labelsHidden()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                if case .quantiles(let tiles) = distribution {
                    Labeled("Tiles") {
                        Stepper(
                            "\(tiles)",
                            value: Binding(
                                get: { tiles }, set: { distribution = .quantiles(tiles: $0) }),
                            in: 3...10)
                    }
                } else {
                    Labeled(listTitle) {
                        TextField(listTitle, text: $text)
                            .textFieldStyle(.roundedBorder)
                            .labelsHidden()
                            .onChange(of: text) { _, text in setList(text) }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if case .percentages(let values, let of) = distribution {
            ValueField(
                title: "Percent of",
                value: Binding(
                    get: { of }, set: { distribution = .percentages(values: values, of: $0) }),
                measure: measure, parameters: parameters, invalid: $invalidOf)
        }
        if case .stdDev(let factors, let sample) = distribution {
            Toggle(
                "Sample (n − 1), not population",
                isOn: Binding(
                    get: { sample }, set: { distribution = .stdDev(factors: factors, sample: $0) }))
        }
    }

    private func setList(_ text: String) {
        guard let list = parseNumberList(text) else {
            invalid = true
            return
        }
        invalid = false
        switch distribution {
        case .percentages(_, let of): distribution = .percentages(values: list, of: of)
        case .percentiles: distribution = .percentiles(values: list)
        case .stdDev(_, let sample): distribution = .stdDev(factors: list, sample: sample)
        case .quantiles: break
        }
    }
}

private struct TrendFields: View {
    @Binding var trend: TrendLine

    var body: some View {
        let type = TrendType(trend.model)
        HStack(alignment: .bottom, spacing: Tokens.space[4]) {
            Labeled("Model") {
                Picker(
                    "Model",
                    selection: Binding(get: { type }, set: { trend.model = $0.model })
                ) {
                    ForEach(TrendType.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .labelsHidden()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Group {
                if case .polynomial(let degree) = trend.model {
                    Labeled("Degree") {
                        Stepper(
                            "\(degree)",
                            value: Binding(
                                get: { degree }, set: { trend.model = .polynomial(degree: $0) }),
                            in: 2...8)
                    }
                } else {
                    Color.clear.frame(height: 1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        VStack(alignment: .leading, spacing: Tokens.space[3]) {
            Toggle("A trend line per colour", isOn: $trend.perColor)
            Toggle("Show 95% confidence bands", isOn: $trend.confidenceBands)
            Toggle("Force the y-intercept to zero", isOn: $trend.forceZeroIntercept)
        }
        if [.logarithmic, .exponential, .power].contains(type) {
            Text("Marks at zero or below are left out of a \(type.label.lowercased()) fit.")
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(Theme.ink3)
        }
    }
}

// MARK: The totals dialog

/// Grand totals, their place and how they total, and subtotals
struct AnalyticsTotalsDialog: View {
    let canSubtotal: Bool
    let apply: (Totals, Bool) -> Void
    let cancel: () -> Void

    @State private var totals: Totals
    @State private var subtotals: Bool

    init(
        totals: Totals, subtotals: Bool, canSubtotal: Bool,
        apply: @escaping (Totals, Bool) -> Void, cancel: @escaping () -> Void
    ) {
        _totals = State(initialValue: totals)
        _subtotals = State(initialValue: subtotals)
        self.canSubtotal = canSubtotal
        self.apply = apply
        self.cancel = cancel
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[5]) {
            Text("Totals")
                .font(.ui(Tokens.FontSize.lg, weight: .semibold))
                .foregroundStyle(Theme.ink1)
                .accessibilityAddTraits(.isHeader)
            Grid(
                alignment: .leading, horizontalSpacing: Tokens.space[5],
                verticalSpacing: Tokens.space[4]
            ) {
                GridRow {
                    Toggle("Column grand totals", isOn: $totals.columnGrandTotals)
                    Picker("Column grand totals at", selection: $totals.columnGrandTotalsAt) {
                        Text("At the top").tag(ColumnTotalSide.top)
                        Text("At the bottom").tag(ColumnTotalSide.bottom)
                    }
                    .labelsHidden()
                    .disabled(!totals.columnGrandTotals)
                }
                GridRow {
                    Toggle("Row grand totals", isOn: $totals.rowGrandTotals)
                    Picker("Row grand totals at", selection: $totals.rowGrandTotalsAt) {
                        Text("On the left").tag(GrandTotalSide.left)
                        Text("On the right").tag(GrandTotalSide.right)
                    }
                    .labelsHidden()
                    .disabled(!totals.rowGrandTotals)
                }
            }
            Toggle(
                canSubtotal
                    ? "Subtotals for every outer header"
                    : "Subtotals (needs two headers on a shelf)",
                isOn: $subtotals)
            Labeled("Total using") {
                Picker("Total using", selection: $totals.using) {
                    Text("Automatic (the underlying rows)").tag(TotalsUsing.automatic)
                    Text("Sum of the marks").tag(TotalsUsing.sum)
                    Text("Average of the marks").tag(TotalsUsing.avg)
                    Text("Minimum of the marks").tag(TotalsUsing.min)
                    Text("Maximum of the marks").tag(TotalsUsing.max)
                }
                .labelsHidden()
                .fixedSize()
            }
            Spacer(minLength: 0)
            DialogFooter(error: nil, ok: { apply(totals, subtotals) }, cancel: cancel)
        }
        .padding(Tokens.space[7])
        .frame(width: AnalyticsItemDialog.width, alignment: .topLeading)
        .frame(minHeight: 300)
        .background(Theme.panel)
        .font(.ui())
    }
}

private struct DialogFooter: View {
    let error: String?
    let ok: () -> Void
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: Tokens.space[4]) {
            if let error {
                Text(error)
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.statusCritical)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            Spacer()
            Button("Cancel", role: .cancel, action: cancel)
                .keyboardShortcut(.cancelAction)
            Button("OK", action: ok)
                .keyboardShortcut(.defaultAction)
        }
    }
}
