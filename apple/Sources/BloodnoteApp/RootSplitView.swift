import SwiftUI
import CompanionCore

struct RootSplitView: View {
    @Bindable var store: CompanionStore
    @State private var showSyncSheet = false
    @State private var columnVisibility: NavigationSplitViewVisibility = .all

    var body: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            SidebarView(store: store, showSyncSheet: $showSyncSheet)
                .navigationSplitViewColumnWidth(min: 200, ideal: 230, max: 280)
        } content: {
            contentColumn
                .navigationSplitViewColumnWidth(min: 250, ideal: 300, max: 400)
        } detail: {
            detailColumn
        }
        .sheet(isPresented: $showSyncSheet) {
            SyncSettingsSheet(store: store)
        }
        .onChange(of: store.selectedView) { _, _ in
            store.syncSelectionToView()
        }
    }

    @ViewBuilder
    private var contentColumn: some View {
        switch store.selectedView {
        case .habits:
            HabitsSummaryColumn(store: store)
        case .todos:
            TodoListsColumn(store: store)
        case .allNotes, .pinned, .folder, .tag:
            NoteListView(store: store)
        }
    }

    @ViewBuilder
    private var detailColumn: some View {
        switch store.selectedView {
        case .habits:
            HabitsView(store: store)
        case .todos:
            TodosView(store: store)
        case .allNotes, .pinned, .folder, .tag:
            if let note = store.selectedNote {
                NoteDetailView(store: store, note: note)
                    .id(note.id)
            } else {
                ContentUnavailableView {
                    Label("No Note Selected", systemImage: "note.text")
                } description: {
                    Text("Select a note from the list or create a new one.")
                } actions: {
                    Button("New Note") {
                        Task { await store.createNote() }
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
        }
    }
}
