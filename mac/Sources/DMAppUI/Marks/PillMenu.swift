import DMCore
import DMSession
import DMSpec
import SwiftUI

// The menu on a pill (port of src/ui/shell/PillMenu.tsx): Dimension or Measure, Discrete or
// Continuous, the date part or date value of a date, the aggregation, and Remove. The groups are
// a pure function of the spec, so the menu, VoiceOver's actions and the tests read the same list.
// The menu itself is the system's: a right-click on the pill opens it, drawn and animated by AppKit.

struct PillMenuItem: Identifiable {
    let id: String
    let label: String
    /// `nil` for a plain action, true or false for a choice that shows a checkmark
    var checked: Bool?
    var disabled = false
    let command: Command
}

struct PillMenuGroup: Identifiable {
    let id: String
    var label: String?
    let items: [PillMenuItem]
}

private let numberAggregations: [Aggregation] = [
    .sum, .avg, .median, .count, .countd, .min, .max, .stdev, .var,
]
private let otherAggregations: [Aggregation] = [.count, .countd, .min, .max, .attr]
private let dateLevels: [(level: DateTrunc, label: String)] = [
    (.year, "Year"), (.quarter, "Quarter"), (.month, "Month"), (.day, "Day"),
]

func pillMenuGroups(_ sheetId: Id, _ pill: Pill, _ dataSource: DataSource) -> [PillMenuGroup] {
    let title = pillTitle(pillText(pill, dataSource))
    let remove = PillMenuGroup(
        id: "remove",
        items: [
            PillMenuItem(
                id: "remove", label: "Remove",
                command: removePillCommand(sheetId: sheetId, pillId: pill.id, title: title))
        ])
    guard let resolved = resolvePill(pill, dataSource), resolved.field != nil else {
        return [remove]
    }
    let isMeasure = resolved.role == .measure
    let isDiscrete = resolved.kind == .discrete
    let numeric = resolved.dataType == .integer || resolved.dataType == .float
    let continuousAllowed = canBeContinuous(resolved.dataType, aggregation: resolved.aggregation)

    var groups = [
        PillMenuGroup(
            id: "role",
            items: [
                PillMenuItem(
                    id: "dimension", label: "Dimension", checked: !isMeasure,
                    command: roleCommand(
                        sheetId: sheetId, pillId: pill.id, title: title, role: .dimension)),
                PillMenuItem(
                    id: "measure", label: "Measure", checked: isMeasure,
                    command: roleCommand(
                        sheetId: sheetId, pillId: pill.id, title: title, role: .measure)),
            ]),
        PillMenuGroup(
            id: "kind",
            items: [
                PillMenuItem(
                    id: "discrete", label: "Discrete", checked: isDiscrete,
                    command: kindCommand(
                        sheetId: sheetId, pillId: pill.id, title: title, discrete: true)),
                PillMenuItem(
                    id: "continuous", label: "Continuous", checked: !isDiscrete,
                    disabled: isDiscrete && !continuousAllowed,
                    command: kindCommand(
                        sheetId: sheetId, pillId: pill.id, title: title, discrete: false)),
            ]),
    ]

    // A date dimension picks its level: a part (May, discrete) or a value (May 2024, continuous)
    if !isMeasure && isDateType(resolved.dataType) {
        groups.append(
            PillMenuGroup(
                id: "date-part", label: "Date Part",
                items: dateLevels.map { level, label in
                    let part = DatePart(rawValue: level.rawValue) ?? .year
                    return PillMenuItem(
                        id: "date-part-\(level.rawValue)", label: label,
                        checked: pill.date == .part(part),
                        command: dateCommand(
                            sheetId: sheetId, pillId: pill.id, title: title, date: .part(part),
                            label: label))
                }))
        groups.append(
            PillMenuGroup(
                id: "date-value", label: "Date Value",
                items: dateLevels.map { level, label in
                    PillMenuItem(
                        id: "date-trunc-\(level.rawValue)", label: label,
                        checked: pill.date == .trunc(level),
                        command: dateCommand(
                            sheetId: sheetId, pillId: pill.id, title: title, date: .trunc(level),
                            label: "continuous \(label)"))
                }))
    }

    // A dimension can be aggregated too, which turns it into a measure
    groups.append(
        PillMenuGroup(
            id: "aggregation", label: isMeasure ? "Aggregation" : "Aggregate as Measure",
            items: (numeric ? numberAggregations : otherAggregations).map { aggregation in
                PillMenuItem(
                    id: "agg-\(aggregation.rawValue)", label: aggregationLabel(aggregation).name,
                    checked: isMeasure && resolved.aggregation == aggregation,
                    command: aggregationCommand(
                        sheetId: sheetId, pillId: pill.id, title: title,
                        aggregation: aggregation))
            }))
    groups.append(remove)
    return groups
}

/// The menu as the system draws it: checkmarks on the current choices, a heading per group
struct PillMenu: View {
    let pill: Pill
    let dataSource: DataSource

    @Environment(\.dragController) private var controller

    var body: some View {
        if let session = controller?.session, let sheetId = session.activeSheetId {
            ForEach(pillMenuGroups(sheetId, pill, dataSource)) { group in
                Section {
                    ForEach(group.items) { item in
                        row(item, session)
                    }
                } header: {
                    if let label = group.label { Text(label) }
                }
            }
        }
    }

    @ViewBuilder private func row(_ item: PillMenuItem, _ session: any ShellSession) -> some View {
        if let checked = item.checked {
            // A choice: picking the checked one again changes nothing
            Toggle(
                item.label,
                isOn: Binding(
                    get: { checked },
                    set: { on in if on { session.dispatch(item.command) } })
            )
            .disabled(item.disabled)
        } else {
            Button(item.label) { session.dispatch(item.command) }
        }
    }
}
