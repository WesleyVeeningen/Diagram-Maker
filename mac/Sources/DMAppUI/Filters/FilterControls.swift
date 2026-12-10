import DMCompiler
import DMCore
import DMSession
import DMSpec
import SwiftUI

// The control for each kind of condition (port of src/ui/filters/controls.tsx). The dialog shows
// one for its draft, a quick filter card for the filter itself (`compact`). A control only
// reports a new condition; who writes it, and as how many undo steps, is the caller's business.

/// The control for a condition, by its kind
struct FilterControl: View {
    let filter: Filter
    let condition: FilterCondition
    let dataSource: DataSource
    let domain: FilterDomain
    var isLoading = false
    var compact = false
    /// `live`: fired while the user is still typing
    let onChange: (FilterCondition, _ live: Bool) -> Void

    var body: some View {
        switch condition {
        case .list(let list):
            ListControl(
                condition: list, domain: domain, isLoading: isLoading, compact: compact,
                plain: isPart
            ) { onChange(.list($0), false) }
        case .range(let range):
            VStack(alignment: .leading, spacing: Tokens.space[4]) {
                RangeSlider(
                    condition: range, domain: domain,
                    type: rangeType(
                        findField(dataSource, filter.field)?.dataType, filter.aggregation)
                ) { onChange(.range($0), false) }
                if !compact {
                    Toggle(
                        "Include null values",
                        isOn: binding(range.includeNull) {
                            var r = range
                            r.includeNull = $0
                            return .range(r)
                        })
                }
            }
        case .wildcard(let wildcard):
            WildcardControl(condition: wildcard, compact: compact) { onChange(.wildcard($0), $1) }
        case .relativeDate(let relative):
            RelativeDateControl(
                condition: relative, weekStart: dataSource.weekStart, compact: compact
            ) { onChange(.relativeDate($0), false) }
        case .special(let special):
            Picker(
                "Keep", selection: binding(special.keep) { .special(SpecialCondition(keep: $0)) }
            ) {
                Text("Null values").tag(SpecialKeep.null)
                Text("Non-null values").tag(SpecialKeep.nonNull)
            }
            .pickerStyle(.radioGroup)
            .labelsHidden()
        case .compare(let compare):
            CompareControl(condition: compare, dataSource: dataSource) {
                onChange(.compare($0), $1)
            }
        case .topN(let top):
            TopControl(condition: top, dataSource: dataSource) { onChange(.topN($0), $1) }
        case .formula(let formula):
            VStack(alignment: .leading, spacing: Tokens.space[3]) {
                Text("Keep the rows where this is true")
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink2)
                TextEditor(
                    text: Binding(
                        get: { formula.formula.string },
                        set: { onChange(.formula(FormulaCondition(formula: JSString($0))), true) })
                )
                .font(.code(Tokens.FontSize.md))
                .frame(minHeight: 80)
                .overlay(
                    RoundedRectangle(cornerRadius: Tokens.Radius.control)
                        .strokeBorder(Theme.ruleStrong))
            }
        case .tuples:
            Text(describeCondition(condition, dataSource, date: filter.date))
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink2)
        }
    }

    private var isPart: Bool {
        if case .part? = filter.date { return true }
        return false
    }

    private func binding<Value>(_ value: Value, _ make: @escaping (Value) -> FilterCondition)
        -> Binding<Value>
    {
        Binding(get: { value }, set: { onChange(make($0), false) })
    }
}

// MARK: List

/// The members a search shows: by their text on screen, ignoring case and accents. Local, so the
/// list follows every keystroke without a query.
public func matchingMembers(_ members: [Scalar], _ search: String, plain: Bool = false) -> [Scalar]
{
    let query = search.trimmingCharacters(in: .whitespaces)
    guard !query.isEmpty else { return members }
    return members.filter {
        formatValue($0, plain: plain).range(
            of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
}

/// The checkbox list: a search field that filters the members as you type (locally, so typing
/// never waits for DuckDB), "(All)", and one checkbox per member. In the dialog, All, None and
/// Exclude, like Tableau's General tab.
struct ListControl: View {
    let condition: ListCondition
    let domain: FilterDomain
    var isLoading = false
    var compact = false
    /// Date parts read 2023, not 2,023
    var plain = false
    let onChange: (ListCondition) -> Void

    @State private var search = ""

    private var shown: [Scalar] { matchingMembers(domain.members, search, plain: plain) }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[3]) {
            if !compact || domain.members.count > 8 {
                TextField("Search", text: $search)
                    .textFieldStyle(.roundedBorder)
                    .controlSize(compact ? .small : .regular)
                    .accessibilityLabel("Search members")
            }
            if domain.members.isEmpty {
                placeholder
            } else {
                list
            }
            if domain.truncated {
                Text(
                    "Showing the first \(maxDomainMembers) members. Use Wildcard or Condition for the rest."
                )
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(Theme.ink3)
            }
            if !compact { footer }
        }
    }

    @ViewBuilder private var placeholder: some View {
        switch domain.status {
        case .failed(let message):
            Label(message, systemImage: "exclamationmark.triangle")
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Theme.statusCritical)
        case .ready where !isLoading:
            Text("No members").font(.ui(Tokens.FontSize.sm)).foregroundStyle(Theme.ink3)
        default:
            if isLoading {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            } else {
                Text(describeCondition(.list(condition)))
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink2)
            }
        }
    }

    private var list: some View {
        let members = shown
        let rows = VStack(alignment: .leading, spacing: 0) {
            if search.isEmpty { allRow }
            ForEach(Array(members.enumerated()), id: \.offset) { _, member in
                MemberRow(
                    title: formatValue(member, plain: plain), isOn: isKept(member, condition),
                    compact: compact,
                    toggle: { onChange(toggleMember(condition, member)) },
                    only: { onChange(keepOnly([member])) })
            }
        }
        return Group {
            if compact && members.count <= 12 {
                rows
            } else {
                ScrollView { LazyVStack(alignment: .leading, spacing: 0) { rows } }
                    .frame(height: compact ? 240 : 260)
                    .background(Theme.sunken.opacity(compact ? 0 : 1))
                    .clipShape(RoundedRectangle(cornerRadius: Tokens.Radius.control))
            }
        }
        // A new answer crossfades in; the old members stay until it arrives
        .opacity(isLoading ? 0.6 : 1)
        .animation(.easeOutToken(Tokens.Duration.fast), value: isLoading)
    }

    /// "(All)": on when everything is kept. Ticking it keeps everything, members that turn up
    /// later included; unticking keeps nothing.
    private var allRow: some View {
        let all = keptMembers(condition, domain.members).count == domain.members.count
        return MemberRow(
            title: "(All)", isOn: all, compact: compact,
            toggle: { onChange(all ? keepNone() : keepAll()) }, only: nil)
    }

    private var footer: some View {
        HStack(spacing: Tokens.space[4]) {
            Button("All") { onChange(keepAll()) }
            Button("None") { onChange(keepNone()) }
            Spacer()
            Toggle(
                "Exclude",
                isOn: Binding(
                    get: { condition.exclude && !keepsEverything(condition) },
                    set: { exclude in
                        onChange(ListCondition(values: condition.values, exclude: exclude))
                    })
            )
            .help("Keep everything except the members you pick")
        }
        .controlSize(.small)
    }
}

/// One member: a checkbox and its name. On a card, "Only" shows on hover, like Tableau's.
private struct MemberRow: View {
    let title: String
    let isOn: Bool
    let compact: Bool
    let toggle: () -> Void
    let only: (() -> Void)?

    @State private var hovered = false

    var body: some View {
        HStack(spacing: Tokens.space[3]) {
            Toggle(isOn: Binding(get: { isOn }, set: { _ in toggle() })) {
                Text(title)
                    .font(.ui(compact ? Tokens.FontSize.sm : Tokens.FontSize.md))
                    .foregroundStyle(Theme.ink1)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .toggleStyle(.checkbox)
            .controlSize(compact ? .small : .regular)
            Spacer(minLength: 0)
            if let only, hovered {
                Button("Only", action: only)
                    .buttonStyle(.plain)
                    .font(.ui(Tokens.FontSize.xs, weight: .medium))
                    .foregroundStyle(Theme.accentStrong)
            }
        }
        .padding(.horizontal, Tokens.space[compact ? 0 : 3])
        .frame(height: compact ? 20 : 24)
        .contentShape(Rectangle())
        .onHover { hovered = $0 }
        .accessibilityActions {
            if let only { Button("Only \(title)", action: only) }
        }
    }
}

// MARK: Wildcard

struct WildcardControl: View {
    let condition: WildcardCondition
    var compact = false
    let onChange: (WildcardCondition, _ live: Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            if !compact {
                Picker("Match", selection: set(\.mode, condition.mode)) {
                    Text("Contains").tag(WildcardMode.contains)
                    Text("Starts with").tag(WildcardMode.startsWith)
                    Text("Ends with").tag(WildcardMode.endsWith)
                    Text("Exactly matches").tag(WildcardMode.exact)
                }
                .pickerStyle(.radioGroup)
            }
            TextField(
                compact ? describeMode : "Value",
                text: Binding(
                    get: { condition.pattern.string },
                    set: { text in
                        var next = condition
                        next.pattern = JSString(text)
                        onChange(next, true)
                    })
            )
            .textFieldStyle(.roundedBorder)
            .controlSize(compact ? .small : .regular)
            if !compact {
                Toggle("Exclude", isOn: set(\.exclude, condition.exclude))
                    .help("Keep the members that don't match")
            }
        }
    }

    private var describeMode: String {
        switch condition.mode {
        case .contains: "Contains"
        case .startsWith: "Starts with"
        case .endsWith: "Ends with"
        case .exact: "Is exactly"
        }
    }

    private func set<Value>(_ key: WritableKeyPath<WildcardCondition, Value>, _ value: Value)
        -> Binding<Value>
    {
        Binding(
            get: { value },
            set: { newValue in
                var next = condition
                next[keyPath: key] = newValue
                onChange(next, false)
            })
    }
}

// MARK: Relative dates

/// Tableau's relative date control: the unit along the top, then previous, this, next, last N,
/// next N and to date, with the days it keeps underneath
struct RelativeDateControl: View {
    let condition: RelativeDateCondition
    let weekStart: WeekStart
    var compact = false
    let onChange: (RelativeDateCondition) -> Void

    /// "Today", for the preview line. Snapshots set it; the app reads the calendar.
    @Environment(\.filterToday) private var today

    private static let units: [DateTrunc] = [.year, .quarter, .month, .week, .day]

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[4]) {
            Picker("Unit", selection: set(\.unit, condition.unit)) {
                ForEach(Self.units, id: \.self) { unit in
                    Text(compact ? String(unit.rawValue.prefix(1)).uppercased() : unitTitle(unit))
                        .tag(unit)
                        .help(unitTitle(unit))
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .controlSize(compact ? .small : .regular)

            if compact {
                Picker("Range", selection: set(\.mode, condition.mode)) { modes }
                    .labelsHidden()
                    .controlSize(.small)
            } else {
                Picker("Range", selection: set(\.mode, condition.mode)) { modes }
                    .pickerStyle(.radioGroup)
                    .labelsHidden()
            }
            if condition.mode == .lastN || condition.mode == .nextN {
                Stepper(value: set(\.n, condition.n ?? 1, wrap: { $0 }), in: 1...999) {
                    Text(
                        "\(condition.mode == .lastN ? "Last" : "Next") \(condition.n ?? 1) \(unitName(condition.n ?? 1))"
                    )
                    .monospacedDigit()
                }
                .controlSize(compact ? .small : .regular)
            }
            if let preview = relativePreview(
                condition, today: today ?? isoToday(), weekStart: weekStart)
            {
                Text(preview)
                    .font(.ui(Tokens.FontSize.sm))
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink2)
            }
            if !compact {
                Toggle("Include null dates", isOn: set(\.includeNull, condition.includeNull))
            }
        }
    }

    @ViewBuilder private var modes: some View {
        let one = condition.unit.rawValue
        Text("Previous \(one)").tag(RelativeDateMode.previous)
        Text("This \(one)").tag(RelativeDateMode.this)
        Text("Next \(one)").tag(RelativeDateMode.next)
        Text("Last N \(one)s").tag(RelativeDateMode.lastN)
        Text("Next N \(one)s").tag(RelativeDateMode.nextN)
        Text("\(unitTitle(condition.unit).dropLast()) to date").tag(RelativeDateMode.toDate)
    }

    private func unitTitle(_ unit: DateTrunc) -> String {
        "\(unit.rawValue.prefix(1).uppercased())\(unit.rawValue.dropFirst())s"
    }

    private func unitName(_ n: Int) -> String {
        n == 1 ? condition.unit.rawValue : "\(condition.unit.rawValue)s"
    }

    private func set<Value>(_ key: WritableKeyPath<RelativeDateCondition, Value>, _ value: Value)
        -> Binding<Value>
    {
        Binding(
            get: { value },
            set: { newValue in
                var next = condition
                next[keyPath: key] = newValue
                onChange(next)
            })
    }

    private func set(
        _ key: WritableKeyPath<RelativeDateCondition, Int?>, _ value: Int,
        wrap: @escaping (Int) -> Int?
    ) -> Binding<Int> {
        Binding(
            get: { value },
            set: { newValue in
                var next = condition
                next[keyPath: key] = wrap(newValue)
                onChange(next)
            })
    }
}

extension EnvironmentValues {
    /// Today as `YYYY-MM-DD` for relative date previews, when it isn't the calendar's
    @Entry var filterToday: String?
}

/// Today in the user's time zone, as `YYYY-MM-DD`
func isoToday() -> String {
    let parts = Calendar.current.dateComponents([.year, .month, .day], from: Date())
    return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
}

// MARK: Condition and Top

/// The measures a condition or Top N can rank by
private func measures(_ dataSource: DataSource) -> [Field] {
    dataSource.fields.filter { $0.role == .measure && $0.base.hidden != true }
}

private let rankAggregations: [Aggregation] = [.sum, .avg, .median, .count, .countd, .min, .max]

/// "By field": SUM(Sales) ≥ 100, like Tableau's Condition tab
struct CompareControl: View {
    let condition: CompareCondition
    let dataSource: DataSource
    let onChange: (CompareCondition, _ live: Bool) -> Void

    var body: some View {
        Grid(
            alignment: .leading, horizontalSpacing: Tokens.space[4],
            verticalSpacing: Tokens.space[4]
        ) {
            GridRow {
                Text("By field").foregroundStyle(Theme.ink2)
                HStack {
                    MeasurePicker(field: set(\.by, condition.by), dataSource: dataSource)
                    Picker("Aggregation", selection: set(\.aggregation, condition.aggregation)) {
                        ForEach(rankAggregations, id: \.self) {
                            Text(aggregationLabel($0).name).tag($0)
                        }
                    }
                    .labelsHidden()
                }
            }
            GridRow {
                Text("Keep").foregroundStyle(Theme.ink2)
                HStack {
                    Picker("Comparison", selection: set(\.op, condition.op)) {
                        Text("=").tag(Comparison.equal)
                        Text("≠").tag(Comparison.notEqual)
                        Text("<").tag(Comparison.less)
                        Text("≤").tag(Comparison.lessOrEqual)
                        Text(">").tag(Comparison.greater)
                        Text("≥").tag(Comparison.greaterOrEqual)
                    }
                    .labelsHidden()
                    .fixedSize()
                    NumberField(
                        value: number,
                        live: { value in
                            var next = condition
                            next.value = .value(value)
                            onChange(next, true)
                        })
                }
            }
        }
    }

    private var number: Double {
        if case .value(let value) = condition.value { return value }
        return 0
    }

    private func set<Value>(_ key: WritableKeyPath<CompareCondition, Value>, _ value: Value)
        -> Binding<Value>
    {
        Binding(
            get: { value },
            set: { newValue in
                var next = condition
                next[keyPath: key] = newValue
                onChange(next, false)
            })
    }
}

/// "Top 10 by SUM(Sales)"
struct TopControl: View {
    let condition: TopN
    let dataSource: DataSource
    let onChange: (TopN, _ live: Bool) -> Void

    var body: some View {
        Grid(
            alignment: .leading, horizontalSpacing: Tokens.space[4],
            verticalSpacing: Tokens.space[4]
        ) {
            GridRow {
                Text("Keep").foregroundStyle(Theme.ink2)
                HStack {
                    Picker("Direction", selection: set(\.direction, condition.direction)) {
                        Text("Top").tag(TopDirection.top)
                        Text("Bottom").tag(TopDirection.bottom)
                    }
                    .labelsHidden()
                    .fixedSize()
                    NumberField(
                        value: Double(count), integer: true,
                        live: { value in
                            var next = condition
                            next.n = .value(max(1, Int(value)))
                            onChange(next, true)
                        }
                    )
                    .frame(width: 70)
                }
            }
            GridRow {
                Text("By").foregroundStyle(Theme.ink2)
                HStack {
                    MeasurePicker(field: set(\.by, condition.by), dataSource: dataSource)
                    Picker("Aggregation", selection: set(\.aggregation, condition.aggregation)) {
                        ForEach(rankAggregations, id: \.self) {
                            Text(aggregationLabel($0).name).tag($0)
                        }
                    }
                    .labelsHidden()
                }
            }
        }
    }

    private var count: Int {
        if case .value(let n) = condition.n { return n }
        return 10
    }

    private func set<Value>(_ key: WritableKeyPath<TopN, Value>, _ value: Value) -> Binding<Value> {
        Binding(
            get: { value },
            set: { newValue in
                var next = condition
                next[keyPath: key] = newValue
                onChange(next, false)
            })
    }
}

private struct MeasurePicker: View {
    @Binding var field: Id
    let dataSource: DataSource

    var body: some View {
        Picker("Field", selection: $field) {
            if field.isEmpty { Text("Choose a field").tag(Id("")) }
            ForEach(measures(dataSource), id: \.id) { Text($0.name.string).tag($0.id) }
        }
        .labelsHidden()
    }
}

/// A number typed in: every keystroke that reads as a number is a live change
private struct NumberField: View {
    let value: Double
    var integer = false
    let live: (Double) -> Void

    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        TextField("Value", text: $text)
            .textFieldStyle(.roundedBorder)
            .monospacedDigit()
            .focused($focused)
            .onAppear { text = formatted }
            .onChange(of: value) { if !focused { text = formatted } }
            .onChange(of: text) { _, typed in
                let cleaned = typed.replacingOccurrences(of: ",", with: "")
                if let number = Double(cleaned), number != value { live(number) }
            }
    }

    private var formatted: String {
        integer ? String(Int(value)) : formatValue(.number(value), plain: true)
    }
}
