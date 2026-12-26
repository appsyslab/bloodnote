import SwiftUI
import CompanionCore

struct SidebarView: View {
    @Bindable var store: CompanionStore
    @Binding var showSyncSheet: Bool
    @State private var showNewFolderAlert = false
    @State private var newFolderName = ""
    @State private var renamingFolder: Folder?
    @State private var renameFolderName = ""

    var body: some View {
        VStack(spacing: 0) {
            List(selection: Binding(
                get: { store.selectedView },
                set: { if let newValue = $0 { store.selectedView = newValue } }
            )) {
                Section("Library") {
                    sidebarRow(title: "All Notes", icon: "note.text", count: store.state.activeNotes.count, tag: .allNotes)
                    sidebarRow(title: "Pinned", icon: "pin.fill", count: store.state.activeNotes.filter(\.pinned).count, tag: .pinned)
                    sidebarRow(title: "Habits", icon: "flame.fill", count: store.state.activeHabits.count, tag: .habits)
                    sidebarRow(title: "Todos & Lists", icon: "checklist", count: store.state.activeTodos.filter { !$0.done }.count, tag: .todos)
                }

                Section {
                    ForEach(store.state.activeFolders) { folder in
                        sidebarRow(
                            title: folder.name,
                            icon: folder.icon,
                            count: store.noteCount(inFolder: folder.id),
                            tag: .folder(folder.id)
                        )
                        .contextMenu {
                            Button("Rename Folder") {
                                renamingFolder = folder
                                renameFolderName = folder.name
                            }
                            Divider()
                            Button("Delete Folder", role: .destructive) {
                                Task { await store.deleteFolder(id: folder.id) }
                            }
                        }
                    }
                } header: {
                    HStack {
                        Text("Folders")
                        Spacer()
                        Button {
                            newFolderName = ""
                            showNewFolderAlert = true
                        } label: {
                            Image(systemName: "plus")
                                .font(.caption.weight(.semibold))
                                .frame(minWidth: 28, minHeight: 28)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("New Folder")
                        .help("New Folder")
                    }
                }

                if !store.state.allTags.isEmpty {
                    Section("Tags") {
                        ForEach(store.state.allTags, id: \.self) { tag in
                            Label("#\(tag)", systemImage: "number")
                                .tag(SmartView.tag(tag))
                        }
                    }
                }
            }
            .listStyle(.sidebar)

            Divider()

            // Engine & Sync status footer
            Button {
                showSyncSheet = true
            } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(statusColor)
                        .frame(width: 8, height: 8)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(store.syncState.label)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.primary)
                        Text(store.activeEngineName)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if store.pendingOutboxCount > 0 {
                        Text("\(store.pendingOutboxCount)")
                            .font(.caption2.monospacedDigit())
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.orange.opacity(0.18))
                            .clipShape(Capsule())
                    }
                    Image(systemName: "gearshape")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .navigationTitle("Bloodnote")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    newFolderName = ""
                    showNewFolderAlert = true
                } label: {
                    Label("New Folder", systemImage: "folder.badge.plus")
                }
                .accessibilityLabel("New Folder")
                .help("New Folder")
            }
        }
        .alert("New Folder", isPresented: $showNewFolderAlert) {
            TextField("Folder name", text: $newFolderName)
            Button("Create") {
                let name = newFolderName
                Task { await store.createFolder(name: name) }
            }
            .disabled(newFolderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Enter a name for the new folder.")
        }
        .alert("Rename Folder", isPresented: Binding(
            get: { renamingFolder != nil },
            set: { if !$0 { renamingFolder = nil } }
        )) {
            TextField("Folder name", text: $renameFolderName)
            Button("Rename") {
                if let folder = renamingFolder {
                    let name = renameFolderName
                    Task { await store.renameFolder(id: folder.id, name: name) }
                }
                renamingFolder = nil
            }
            .disabled(renameFolderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) { renamingFolder = nil }
        } message: {
            Text("Enter a new name for this folder.")
        }
    }

    private func sidebarRow(title: String, icon: String, count: Int, tag: SmartView) -> some View {
        HStack {
            Label(title, systemImage: icon)
            Spacer()
            if count > 0 {
                Text("\(count)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
        }
        .tag(tag)
    }

    private var statusColor: Color {
        switch store.syncState {
        case .connected: return .green
        case .syncing, .connecting: return .orange
        case .localOnly: return AppTheme.accentGold
        case .error: return .red
        }
    }
}
