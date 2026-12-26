import SwiftUI
import CompanionCore

struct NoteListView: View {
    @Bindable var store: CompanionStore

    private var pinnedNotes: [Note] {
        store.filteredNotes.filter(\.pinned)
    }

    private var regularNotes: [Note] {
        store.filteredNotes.filter { !$0.pinned }
    }

    private var titleText: String {
        switch store.selectedView {
        case .allNotes: return "All Notes"
        case .pinned: return "Pinned"
        case .folder(let id): return store.state.activeFolders.first(where: { $0.id == id })?.name ?? "Folder"
        case .tag(let tag): return "#\(tag)"
        case .habits: return "Habits"
        case .todos: return "Todos"
        }
    }

    var body: some View {
        List(selection: $store.selectedNoteId) {
            if !pinnedNotes.isEmpty {
                Section("Pinned") {
                    ForEach(pinnedNotes) { note in
                        noteRow(note)
                    }
                }
            }

            Section(pinnedNotes.isEmpty ? "Notes" : "Others") {
                ForEach(regularNotes) { note in
                    noteRow(note)
                }
            }
        }
        .searchable(text: $store.searchQuery, prompt: "Search notes & tags")
        .navigationTitle(titleText)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    Task { await store.createNote() }
                } label: {
                    Label("New Note", systemImage: "square.and.pencil")
                }
                .help("Create a new note (⌘N)")
            }
        }
        .overlay {
            if store.filteredNotes.isEmpty {
                if !store.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ContentUnavailableView.search(text: store.searchQuery)
                } else {
                    ContentUnavailableView {
                        Label(emptyTitle, systemImage: emptyIcon)
                    } description: {
                        Text(emptyDescription)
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

    private var emptyTitle: String {
        switch store.selectedView {
        case .pinned: return "No Pinned Notes"
        case .folder: return "Empty Folder"
        case .tag(let tag): return "No Notes Tagged #\(tag)"
        default: return "No Notes Yet"
        }
    }

    private var emptyIcon: String {
        switch store.selectedView {
        case .pinned: return "pin.slash"
        case .folder: return "folder"
        case .tag: return "tag"
        default: return "note.text"
        }
    }

    private var emptyDescription: String {
        switch store.selectedView {
        case .pinned: return "Pin important notes to keep them at the top."
        case .folder: return "Create a note inside this folder to get started."
        case .tag: return "Add this tag to a note or create a new one."
        default: return "Create your first note to get started."
        }
    }

    private func noteRow(_ note: Note) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                if note.pinned {
                    Image(systemName: "pin.fill")
                        .font(.caption2)
                        .foregroundStyle(AppTheme.accentGold)
                }
                Text(note.title.isEmpty ? "Untitled Note" : note.title)
                    .font(.headline)
                    .lineLimit(1)
            }

            Text(note.previewLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)

            HStack(spacing: 8) {
                Text(AppTheme.relativeDateString(from: note.updatedAt))
                    .font(.caption2)
                    .foregroundStyle(.tertiary)

                let progress = note.checklistProgress
                if progress.total > 0 {
                    Label("\(progress.completed)/\(progress.total)", systemImage: "checklist")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(progress.completed == progress.total ? .green : .secondary)
                }

                if let firstTag = note.tags.first {
                    Text("#\(firstTag)")
                        .font(.caption2)
                        .foregroundStyle(AppTheme.accentGold)
                }
            }
        }
        .padding(.vertical, 3)
        .tag(note.id)
        .contextMenu {
            Button(note.pinned ? "Unpin" : "Pin") {
                Task { await store.togglePin(noteId: note.id) }
            }
            Divider()
            Button("Delete", role: .destructive) {
                Task { await store.deleteNote(noteId: note.id) }
            }
        }
    }
}
