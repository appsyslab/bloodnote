import SwiftUI
import CompanionCore
import CompanionSync

struct SyncSettingsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: CompanionStore

    @State private var serverURLString = "http://127.0.0.1:8787"
    @State private var spaceId = "personal-space"
    @State private var passphrase = ""
    @State private var statusMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Core Engine") {
                    LabeledContent("Engine", value: store.activeEngineName)
                    LabeledContent("ABI Version", value: "v\(store.engineVersion)")
                    LabeledContent("Device ID", value: store.deviceId)
                    LabeledContent("Pending Outbox", value: "\(store.pendingOutboxCount) deltas")
                }

                Section("Encrypted Sync Relay") {
                    TextField("Server URL", text: $serverURLString)
                    TextField("Space ID", text: $spaceId)
                    SecureField("E2EE Passphrase", text: $passphrase)
                    if store.syncPort != nil {
                        Button("Disconnect (Local Only)", role: .destructive) {
                            store.disconnectSync()
                            statusMessage = "Switched to local-only mode."
                        }
                    }
                }

                if let statusMessage {
                    Section {
                        Text(statusMessage)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if let err = store.lastError {
                    Section("Last Error") {
                        Text(err)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Sync & Core")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect & Sync") {
                        connectAndSync()
                    }
                    .disabled(spaceId.trimmingCharacters(in: .whitespaces).isEmpty || passphrase.isEmpty)
                }
            }
        }
        .frame(minWidth: 420, minHeight: 360)
    }

    private func connectAndSync() {
        let trimmed = serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = url.host, !host.isEmpty else {
            statusMessage = "Enter a valid http:// or https:// server URL."
            return
        }
        let crypto = CryptoBox(passphrase: passphrase, spaceId: spaceId)
        let client = SyncClient(baseURL: url, spaceId: spaceId, crypto: crypto)
        store.syncPort = client
        statusMessage = "Syncing with \(host)…"
        Task {
            await store.syncNow(spaceId: spaceId)
            statusMessage = store.syncState.label
        }
    }
}
