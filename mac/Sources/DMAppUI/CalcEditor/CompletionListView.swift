import SwiftUI

// The completion list under the caret, and the documentation of the function it has selected.
// It is keyboard driven and shows many times a minute, so it appears and changes with no
// transition at all (emil-design-eng: never animate what the keyboard does). The keyboard stays in
// the text view; a click on a row accepts it.

struct CompletionListView: View {
    let model: CalcEditorModel

    static let rowHeight: CGFloat = 22
    static let visibleRows = 8

    var body: some View {
        if let list = model.completion {
            VStack(alignment: .leading, spacing: 0) {
                rows(list)
                if let item = model.activeItem, item.kind == .function {
                    Rectangle().fill(Theme.rule).frame(height: 1)
                    FunctionDocView(item: item)
                }
            }
            .frame(width: FormulaEditorCoordinator.listWidth, alignment: .leading)
            .background(Theme.raised)
            .clipShape(.rect(cornerRadius: Tokens.Radius.panel))
            .overlay {
                RoundedRectangle(cornerRadius: Tokens.Radius.panel)
                    .strokeBorder(Theme.ruleStrong, lineWidth: 1)
            }
            .shadow(color: .black.opacity(0.14), radius: 10, y: 4)
            .transaction { transaction in
                transaction.animation = nil
                transaction.disablesAnimations = true
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Suggestions")
        }
    }

    private func rows(_ list: CompletionList) -> some View {
        let visible = min(list.items.count, Self.visibleRows)
        return ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(spacing: 0) {
                    ForEach(Array(list.items.enumerated()), id: \.offset) { index, item in
                        CompletionRow(item: item, active: index == model.activeIndex)
                            .id(index)
                            .contentShape(.rect)
                            .onTapGesture { model.accept(item) }
                    }
                }
                .padding(4)
            }
            .scrollIndicators(list.items.count > Self.visibleRows ? .automatic : .never)
            .frame(height: CGFloat(visible) * Self.rowHeight + 8)
            .onChange(of: model.activeIndex) { _, index in
                withoutAnimation { proxy.scrollTo(index) }
            }
        }
    }
}

private struct CompletionRow: View {
    let item: Completion
    let active: Bool

    var body: some View {
        HStack(spacing: 8) {
            KindBadge(kind: item.kind)
            Text(item.label)
                .font(.code(Tokens.FontSize.sm))
                .foregroundStyle(Theme.ink1)
                .lineLimit(1)
            Spacer(minLength: 8)
            if item.kind != .function {
                Text(item.detail)
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 8)
        .frame(height: CompletionListView.rowHeight)
        .background {
            if active {
                RoundedRectangle(cornerRadius: 5).fill(Theme.accentWash)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

/// A one-letter badge for what the suggestion is, the way Xcode marks its completions
private struct KindBadge: View {
    let kind: Completion.Kind

    var body: some View {
        Text(letter)
            .font(.system(size: 10, weight: .bold, design: .monospaced))
            .foregroundStyle(color)
            .frame(width: 16, height: 16)
            .background(RoundedRectangle(cornerRadius: 4).fill(color.opacity(0.14)))
            .accessibilityLabel(kind.rawValue)
    }

    private var letter: String {
        switch kind {
        case .function: "f"
        case .field: "#"
        case .parameter: "$"
        case .keyword: "k"
        }
    }

    private var color: Color {
        switch kind {
        case .function: Theme.accentStrong
        case .field: Theme.pillContinuousInk
        case .parameter: Theme.statusGood
        case .keyword: Theme.accentInk
        }
    }
}

/// The selected function: its signatures, what it does and an example
private struct FunctionDocView: View {
    let item: Completion

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(item.signatures, id: \.self) { signature in
                    Text(signature)
                        .font(.code(Tokens.FontSize.xs, weight: .medium))
                        .foregroundStyle(Theme.ink1)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let description = item.description {
                Text(description)
                    .font(.ui(Tokens.FontSize.sm))
                    .foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let example = item.example, !example.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("Example")
                        .font(.ui(Tokens.FontSize.xs, weight: .medium))
                        .foregroundStyle(Theme.ink3)
                    Text(example)
                        .font(.code(Tokens.FontSize.xs))
                        .foregroundStyle(Theme.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
