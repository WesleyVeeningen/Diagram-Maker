import AppKit
import DMCore
import DMSpec
import SwiftUI

/// The data pane: the data source, a field search, Dimensions (with hierarchies), Measures and
/// Parameters. Fields drag out of it onto shelves; a pill dragged back into it is removed.
struct DataPane: View {
    let dataSource: DataSource
    let parameters: [Parameter]
    @Binding var search: String
    var searchFocused: FocusState<Bool>.Binding

    var body: some View {
        let sections = fieldSections(dataSource, parameters: parameters, search: search)
        VStack(alignment: .leading, spacing: 0) {
            header
            SearchField(text: $search, isFocused: searchFocused)
                .padding(.horizontal, Tokens.space[5])
                .padding(.bottom, Tokens.space[4])
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.space[4]) {
                    FieldSection(
                        title: "Dimensions", count: sections.dimensionCount,
                        items: sections.dimensions, dataSource: dataSource)
                    FieldSection(
                        title: "Measures", count: sections.measureCount, items: sections.measures,
                        dataSource: dataSource)
                    if !sections.parameters.isEmpty {
                        ParameterSection(parameters: sections.parameters)
                    }
                    if sections.dimensionCount + sections.measureCount == 0 && !search.isEmpty {
                        Text("No fields match “\(search)”")
                            .font(.ui())
                            .foregroundStyle(Theme.ink3)
                            .padding(.horizontal, Tokens.space[5])
                    }
                }
                .padding(.horizontal, Tokens.space[4])
                .padding(.bottom, Tokens.space[6])
            }
            .scrollIndicators(.automatic)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(SidebarBackground())
        .dropTarget(.remove, layout: .single, order: TargetOrder.dataPane, radius: 0)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Data")
    }

    private var header: some View {
        HStack(spacing: Tokens.space[3]) {
            Image(systemName: "cylinder.split.1x2")
                .font(.system(size: 12))
                .foregroundStyle(Theme.ink3)
            Text(dataSource.name.string)
                .font(.ui(Tokens.FontSize.md, weight: .semibold))
                .foregroundStyle(Theme.ink1)
                .lineLimit(1)
            Spacer(minLength: 0)
            if case .file(let file) = dataSource.connection {
                Text(file.fileName.string)
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(.horizontal, Tokens.space[5])
        .padding(.top, Tokens.space[5])
        .padding(.bottom, Tokens.space[4])
    }
}

/// The pane's background: the system sidebar material, as a Mac sidebar has. The system swaps
/// it for a solid colour under Reduce Transparency and Increase Contrast.
struct SidebarBackground: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = .sidebar
        view.blendingMode = .behindWindow
        view.state = .followsWindowActiveState
        return view
    }

    func updateNSView(_ view: NSVisualEffectView, context: Context) {}
}

/// The field search. ⌘F (Edit ▸ Find) focuses it.
struct SearchField: View {
    @Binding var text: String
    var isFocused: FocusState<Bool>.Binding

    var body: some View {
        HStack(spacing: Tokens.space[3]) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11))
                .foregroundStyle(Theme.ink3)
            TextField("Search fields", text: $text)
                .textFieldStyle(.plain)
                .font(.ui(Tokens.FontSize.sm))
                .focused(isFocused)
            if text.isEmpty {
                Text("⌘F")
                    .font(.ui(Tokens.FontSize.xs))
                    .foregroundStyle(Theme.ink3)
                    .accessibilityHidden(true)
            } else {
                Button {
                    text = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.ink3)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, Tokens.space[4])
        .frame(height: 26)
        .background(
            RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                .fill(Theme.sunken)
        )
        .focusRing(isFocused.wrappedValue, radius: Tokens.Radius.control)
    }
}

/// A collapsible section: DIMENSIONS 11
struct FieldSection: View {
    let title: String
    let count: Int
    let items: [FieldTreeItem]
    let dataSource: DataSource

    @State private var isOpen = true

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[1]) {
            SectionHeader(title: title, count: count, isOpen: $isOpen)
                .dataPaneMenu(dataSource)
            if isOpen {
                ForEach(items, id: \.self) { item in
                    switch item {
                    case .field(let field):
                        FieldRow(field: field, dataSource: dataSource)
                    case .hierarchy(let hierarchy, let levels):
                        HierarchyRow(hierarchy: hierarchy)
                        ForEach(levels, id: \.id) { field in
                            FieldRow(field: field, dataSource: dataSource, indent: 1)
                        }
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(title), \(count)")
    }
}

struct SectionHeader: View {
    let title: String
    let count: Int
    @Binding var isOpen: Bool

    var body: some View {
        Button {
            isOpen.toggle()
        } label: {
            HStack(spacing: Tokens.space[3]) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(Theme.ink3)
                    .rotationEffect(.degrees(isOpen ? 90 : 0))
                CapsLabel(title)
                Text("\(count)")
                    .font(.ui(Tokens.FontSize.xs))
                    .monospacedDigit()
                    .foregroundStyle(Theme.ink3)
                Spacer()
            }
            .padding(.horizontal, Tokens.space[2])
            .frame(height: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(isOpen ? "expanded" : "collapsed")
    }
}

/// One field: its type icon (tinted cobalt for measures) and its name in the system font.
/// Mono is for code, so field names are not mono.
struct FieldRow: View {
    let field: Field
    let dataSource: DataSource
    var indent = 0

    @State private var isHovered = false

    var body: some View {
        let text = fieldText(field, dataSource)
        SourceFocusReader { selected in
            HStack(spacing: Tokens.space[4]) {
                Image(systemName: fieldIcon(field).symbol)
                    .font(.system(size: 11))
                    .frame(width: 14)
                    .foregroundStyle(
                        selected
                            ? Theme.accentStrong
                            : field.role == .measure ? Theme.series(0) : Theme.ink3)
                Text(field.name.string)
                    .font(.ui(Tokens.FontSize.md))
                    .foregroundStyle(Theme.ink1)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 0)
                if case .calc = field {
                    Text("calc")
                        .font(.code(Tokens.FontSize.xs))
                        .foregroundStyle(Theme.ink3)
                        .padding(.horizontal, Tokens.space[2])
                        .background(Capsule().fill(Theme.sunken))
                }
            }
            .padding(.leading, Tokens.space[4] + CGFloat(indent) * 16)
            .padding(.trailing, Tokens.space[4])
            .frame(height: 26)
            .background(
                RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous)
                    .fill(selected ? Theme.selected : isHovered ? Theme.hover : .clear)
            )
            .contentShape(Rectangle())
        }
        .onHover { isHovered = $0 }
        .dragSource(.field(field.id), text: text)
        .fieldMenu(field, dataSource)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(field.name.string), \(field.role.rawValue)")
        .accessibilityHint("Space to add it to a shelf")
    }
}

struct HierarchyRow: View {
    let hierarchy: Hierarchy

    var body: some View {
        HStack(spacing: Tokens.space[4]) {
            Image(systemName: "list.bullet.indent")
                .font(.system(size: 11))
                .frame(width: 14)
                .foregroundStyle(Theme.ink3)
            Text(hierarchy.name.string)
                .font(.ui(Tokens.FontSize.md))
                .foregroundStyle(Theme.ink2)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.space[4])
        .frame(height: 26)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(hierarchy.name.string), hierarchy")
    }
}

struct ParameterSection: View {
    let parameters: [Parameter]
    @State private var isOpen = true

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.space[1]) {
            SectionHeader(title: "Parameters", count: parameters.count, isOpen: $isOpen)
            if isOpen {
                ForEach(parameters, id: \.id) { parameter in
                    HStack(spacing: Tokens.space[4]) {
                        Image(systemName: "slider.horizontal.3")
                            .font(.system(size: 11))
                            .frame(width: 14)
                            .foregroundStyle(Theme.series(0))
                        Text(parameter.name.string)
                            .font(.ui(Tokens.FontSize.md))
                            .foregroundStyle(Theme.ink1)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, Tokens.space[4])
                    .frame(height: 26)
                    .contentShape(Rectangle())
                    .parameterMenu(parameter)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}
