import AppKit
import DMCore
import DMSession
import DMSpec
import SwiftUI
import Testing

@testable import DMAppUI

/// Every data pane dialog (each set kind on its own) and each kind of parameter control card, on
/// the sample workbook with members handed in, drawn offscreen in light and dark
@MainActor @Suite(.serialized) struct DataPaneSnapshotTests {
    static let themes: [(String, NSAppearance.Name)] = [("light", .aqua), ("dark", .darkAqua)]

    /// The dialog each snapshot shows, as the editor opens it, then filled in like a user would
    static func dialog(_ name: String) throws -> (FieldDialog, CGSize) {
        let (_, editor, _) = dataPaneSession()
        let regions: [Scalar] = ["East", "North", "South", "West", .null]
        switch name {
        case "bin":
            editor.createBins(of: "sales", in: "orders")
            guard case .bin(var draft)? = editor.dialog else { throw Failure("no dialog") }
            draft.range = FieldRange(min: 0.44, max: 22_638.48, count: 9994)
            draft.rangeStatus = .ready
            return (.bin(draft), CGSize(width: 440, height: 250))
        case "group":
            editor.createGroup(of: "region", in: "orders")
            guard case .group(var draft)? = editor.dialog else { throw Failure("no dialog") }
            draft.members = MemberList(status: .ready, values: regions)
            draft.picked = ["East", "West"]
            draft.label = "Coasts"
            draft.groupPicked()
            draft.picked = ["North"]
            return (.group(draft), CGSize(width: 600, height: 440))
        case "set-members", "set-condition", "set-top":
            editor.createSet(of: "region", in: "orders")
            guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
            draft.members = MemberList(status: .ready, values: regions)
            draft.picked = ["East", "South"]
            if name == "set-condition" {
                draft.mode = .condition
                draft.threshold = .fixed("100000")
            } else if name == "set-top" {
                draft.mode = .topN
                draft.n = .parameter("top_n")
            }
            return (.set(draft), CGSize(width: 520, height: 440))
        case "set-combined":
            for members: [Scalar] in [["East"], ["East", "West"]] {
                editor.createSet(of: "region", in: "orders")
                guard case .set(var draft)? = editor.dialog else { throw Failure("no dialog") }
                draft.picked = members
                editor.dialog = .set(draft)
                editor.commit()
            }
            let first = try #require(
                editor.session.workbook.dataSources[0].fields.first { $0.source == "set" })
            editor.combine(first.id, in: "orders")
            guard case .set(let draft)? = editor.dialog else { throw Failure("no dialog") }
            return (.set(draft), CGSize(width: 520, height: 440))
        case "parameter-range", "parameter-list":
            editor.createParameter()
            guard case .parameter(var draft)? = editor.dialog else { throw Failure("no dialog") }
            if name == "parameter-list" {
                draft.dataType = .string
                draft.kind = .list
                draft.listLines = "east = East\nwest = West"
                draft.valueText = "east"
            }
            return (.parameter(draft), CGSize(width: 460, height: 380))
        case "rename":
            editor.rename("profit_ratio", in: "orders")
            guard case .rename(var draft)? = editor.dialog else { throw Failure("no dialog") }
            draft.name = "Region"
            return (.rename(draft), CGSize(width: 440, height: 160))
        default:
            throw Failure("no dialog called \(name)")
        }
    }

    nonisolated static let dialogs = [
        "bin", "group", "set-members", "set-condition", "set-top", "set-combined",
        "parameter-range", "parameter-list", "rename",
    ]

    @Test(arguments: dialogs)
    func `data pane dialog`(name: String) throws {
        let (dialog, size) = try Self.dialog(name)
        for (theme, appearance) in Self.themes {
            let view = FieldDialogContent(dialog: .constant(dialog), save: {}, cancel: {})
            let bitmap = try Snapshot.render(view, size: size, appearance: appearance)
            try Snapshot.assertMatches(bitmap, named: "data-pane-dialog-\(name)-\(theme)")
        }
    }

    // MARK: Parameter controls

    nonisolated static let cards: [(name: String, height: CGFloat)] = [
        ("slider", 84), ("list", 76), ("toggle", 76), ("input", 76),
    ]

    static func parameter(_ name: String) -> Parameter {
        switch name {
        case "slider":
            Parameter(
                id: "top_n", name: "Top N", dataType: .integer, value: 10,
                allowed: .range(min: .number(1), max: .number(20), step: 1))
        case "list":
            Parameter(
                id: "metric", name: "Metric", dataType: .string, value: "profit",
                allowed: .list(values: [
                    ParameterListValue(value: "sales", alias: "Sales"),
                    ParameterListValue(value: "profit", alias: "Profit"),
                ]))
        case "toggle":
            Parameter(
                id: "show", name: "Show Returns", dataType: .boolean, value: true, allowed: .all)
        default:
            Parameter(
                id: "growth", name: "Growth Rate", dataType: .float, value: 0.05, allowed: .all)
        }
    }

    @Test(arguments: cards.map(\.name))
    func `parameter control card`(name: String) throws {
        let spec = try #require(Self.cards.first { $0.name == name })
        let parameter = Self.parameter(name)
        for (theme, appearance) in Self.themes {
            let view = ParameterCard(parameter: parameter, commit: { _ in true })
                .frame(width: Tokens.Layout.cardsWidth, height: spec.height, alignment: .top)
                .background(Theme.panel)
            let bitmap = try Snapshot.render(
                view, size: CGSize(width: Tokens.Layout.cardsWidth, height: spec.height),
                appearance: appearance)
            try Snapshot.assertMatches(bitmap, named: "parameter-card-\(name)-\(theme)")
        }
    }
}
