import DMPostgres
import SwiftUI

/// The connect sheet: a Mac form with the labels on the left, the way System Settings and Mail's
/// account sheets are laid out. Return connects (then opens), Escape cancels what runs and then
/// closes. Nothing typed here is kept: no `@AppStorage`, no restoration, and the password field
/// is a `SecureField`, which can't be copied to the pasteboard.
struct ConnectSheet: View {
    @Bindable var model: ConnectModel
    @FocusState private var focus: Field?

    private enum Field: Hashable {
        case host, database, user, password, rows
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            header
            Group {
                switch model.step {
                case .login: loginForm
                case .table: tablePicker
                }
            }
            .disabled(model.activity != nil)
            footer
        }
        .padding(20)
        .frame(width: 480)
        .fixedSize(horizontal: false, vertical: true)
        .defaultFocus($focus, initialFocus)
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.ui(Tokens.FontSize.lg, weight: .semibold))
            Text(subtitle)
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var title: String {
        switch (model.purpose, model.step) {
        case (.reconnect(_, let name), _): "Sign in to read \(name)"
        case (.open, .login): "Connect to Postgres"
        case (.open, .table): "Pick a table"
        }
    }

    private var subtitle: String {
        switch (model.purpose, model.step) {
        // The server the workbook names, so a look-alike host is plain to see before signing in
        case (.reconnect, _):
            "This workbook reads a table from \(model.database) on \(model.host). Every query is read-only."
        case (.open, .login):
            "Every query is read-only. The password is kept in your keychain, nowhere else."
        case (.open, .table):
            "The table is read into this workbook once, so every feature works offline too. Refresh it from the Data menu."
        }
    }

    // MARK: Step 1, the login

    private var loginForm: some View {
        Form {
            LabeledContent("Server:") {
                HStack(spacing: 6) {
                    TextField("Host", text: $model.host, prompt: Text("Host name or address"))
                        .labelsHidden()
                        .focused($focus, equals: .host)
                    TextField("Port", text: $model.port, prompt: Text("5432"))
                        .labelsHidden()
                        .frame(width: 64)
                        .accessibilityLabel("Port")
                }
            }
            .disabled(model.serverIsFixed)
            TextField("Database:", text: $model.database)
                .focused($focus, equals: .database)
                .disabled(model.serverIsFixed)
            LabeledContent("User:") {
                HStack(spacing: 6) {
                    TextField("User", text: $model.user)
                        .labelsHidden()
                        .textContentType(.username)
                        .focused($focus, equals: .user)
                    if !model.savedLogins.isEmpty { savedLoginsMenu }
                }
            }
            SecureField(
                "Password:", text: $model.password,
                prompt: Text(model.usesSavedPassword ? "Saved in your keychain" : "Optional")
            )
            .focused($focus, equals: .password)
            Picker("SSL:", selection: $model.sslMode) {
                ForEach(SSLMode.allCases, id: \.self) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            Toggle("Remember the password in my keychain", isOn: $model.remember)
        }
        .formStyle(.columns)
        .autocorrectionDisabled()
    }

    private var savedLoginsMenu: some View {
        Menu {
            ForEach(model.savedLogins, id: \.user) { login in
                Button(login.user) { model.choose(login) }
            }
        } label: {
            Image(systemName: "key")
                .accessibilityLabel("Saved logins")
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Sign in with a login saved in your keychain")
    }

    // MARK: Step 2, the table

    private var tablePicker: some View {
        Form {
            if !model.schemas.isEmpty {
                Picker(
                    "Schema:",
                    selection: Binding(get: { model.schema }, set: { model.selectSchema($0) })
                ) {
                    ForEach(model.schemas, id: \.self) { Text($0).tag($0) }
                }
                .disabled(model.schemas.count < 2)
            }
            LabeledContent("Table:") {
                if model.tables.isEmpty {
                    ContentUnavailableView(
                        "No tables to read", systemImage: "tablecells",
                        description: Text("This user may not read any table in this database.")
                    )
                    .frame(height: 200)
                } else {
                    tableList
                }
            }
            TextField("Rows:", text: $model.rowLimit, prompt: Text("All"))
                .focused($focus, equals: .rows)
                .frame(width: 160)
            Text("The first rows only. Empty for the whole table.")
                .font(.ui(Tokens.FontSize.xs))
                .foregroundStyle(.secondary)
        }
        .formStyle(.columns)
    }

    private var tableList: some View {
        List(model.tablesInSchema, selection: $model.tableId) { table in
            HStack(spacing: 6) {
                Image(systemName: table.isView ? "rectangle.stack" : "tablecells")
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                Text(table.name)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
                if table.isView {
                    Text("View").foregroundStyle(.secondary)
                }
            }
            .tag(table.id)
        }
        // A double-click opens it, like a file in an open panel
        .contextMenu(forSelectionType: CatalogTable.ID.self, menu: { _ in }) { _ in
            model.submit()
        }
        .listStyle(.bordered)
        .alternatingRowBackgrounds()
        .frame(height: 200)
    }

    // MARK: Footer

    private var footer: some View {
        HStack(alignment: .center, spacing: 8) {
            status
            Spacer(minLength: 12)
            Button("Cancel", role: .cancel) { model.cancel() }
                .keyboardShortcut(.cancelAction)
            Button(model.submitTitle) { model.submit() }
                .keyboardShortcut(.defaultAction)
                .disabled(!model.canSubmit)
        }
    }

    @ViewBuilder private var status: some View {
        if let activity = model.activity {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(activityText(activity))
                    .monospacedDigit()
            }
            .font(.ui(Tokens.FontSize.sm))
            .foregroundStyle(.secondary)
        } else if let error = model.error {
            Label(error, systemImage: "exclamationmark.triangle.fill")
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(Color(nsColor: .systemRed))
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.updatesFrequently)
        } else if let problem = model.problem {
            Text(problem)
                .font(.ui(Tokens.FontSize.sm))
                .foregroundStyle(.secondary)
        }
    }

    private func activityText(_ activity: ConnectModel.Activity) -> String {
        switch activity {
        case .connecting: "Connecting…"
        case .listingTables: "Reading the catalog…"
        case .reading(let rows) where rows == 0: "Reading the table…"
        case .reading(let rows): "\(rows.formatted()) rows read…"
        }
    }

    private var initialFocus: Field {
        if model.serverIsFixed { return model.user.isEmpty ? .user : .password }
        return model.database.isEmpty ? .database : .host
    }
}
