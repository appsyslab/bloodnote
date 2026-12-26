import SwiftUI
import CompanionCore

struct NoteDetailView: View {
    @Bindable var store: CompanionStore
    let note: Note

    @State private var title: String
    @State private var bodyMd: String
    @State private var tagsText: String
    @State private var folderId: String?
    @State private var showChecklistPreview = true
    @State private var saveTask: Task<Void, Never>?
    @State private var isDeleted = false
    @State private var isDirty = false

    init(store: CompanionStore, note: Note) {
        self.store = store
        self.note = note
        _title = State(initialValue: note.title)
        _bodyMd = State(initialValue: note.bodyMd)
        _tagsText = State(initialValue: note.tags.joined(separator: ", "))
        _folderId = State(initialValue: note.folderId)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Header: Title + Meta
            VStack(alignment: .leading, spacing: 10) {
                TextField("Note Title", text: $title)
                    .font(.largeTitle.bold())
                    .textFieldStyle(.plain)
                    .onChange(of: title) { _, _ in scheduleSave() }

                HStack(spacing: 12) {
                    Image(systemName: "tag")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    TextField("tags, comma-separated", text: $tagsText)
                        .font(.caption)
                        .textFieldStyle(.plain)
                        .onChange(of: tagsText) { _, _ in scheduleSave() }

                    Spacer()

                    Picker("Folder", selection: $folderId) {
                        Text("No Folder").tag(String?.none)
                        ForEach(store.state.activeFolders) { folder in
                            Text(folder.name).tag(Optional(folder.id))
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .frame(maxWidth: 160)
                    .onChange(of: folderId) { _, _ in scheduleSave() }
                }

                // Formatting hints bar
                HStack(spacing: 8) {
                    formatChip("H1") { appendLine("# ") }
                    formatChip("H2") { appendLine("## ") }
                    formatChip("Checklist") { appendLine("- [ ] ") }
                    formatChip("Bold") { appendInline("**bold**") }
                    formatChip("Code") { appendInline("`code`") }

                    Spacer()

                    Text("\(liveWordCount) words")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.tertiary)
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 18)
            .padding(.bottom, 12)

            Divider()

            // Interactive checklist quick-toggle strip (if note has checklist lines)
            if showChecklistPreview && !checklistLines.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(checklistLines, id: \.lineIndex) { item in
                            Button {
                                toggleChecklistLine(at: item.lineIndex)
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: item.checked ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(item.checked ? .green : .secondary)
                                    Text(item.text)
                                        .font(.caption)
                                        .strikethrough(item.checked)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(AppTheme.cardBackground)
                                .clipShape(Capsule())
                                .overlay(Capsule().stroke(AppTheme.subtleBorder, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.vertical, 8)
                }
                Divider()
            }

            // Markdown Editor
            TextEditor(text: $bodyMd)
                .font(.body.monospaced())
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .scrollContentBackground(.hidden)
                .background(AppTheme.editorBackground)
                .onChange(of: bodyMd) { _, _ in scheduleSave() }
        }
        .background(AppTheme.editorBackground)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button {
                    showChecklistPreview.toggle()
                } label: {
                    Label("Checklist Strip", systemImage: "checklist")
                }
                .help("Toggle interactive checklist bar")

                Button {
                    Task { await store.togglePin(noteId: note.id) }
                } label: {
                    Label(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.fill" : "pin")
                }
                .foregroundStyle(note.pinned ? AppTheme.accentGold : .primary)

                Button(role: .destructive) {
                    isDeleted = true
                    isDirty = false
                    saveTask?.cancel()
                    Task { await store.deleteNote(noteId: note.id) }
                } label: {
                    Label("Delete", systemImage: "trash")
                }
            }
        }
        .onDisappear {
            flushSave()
        }
    }

    private struct ChecklistItem {
        let lineIndex: Int
        let checked: Bool
        let text: String
    }

    private var liveWordCount: Int {
        bodyMd.split { $0.isWhitespace || $0.isNewline }.count
    }

    private var checklistLines: [ChecklistItem] {
        let lines = bodyMd.components(separatedBy: "\n")
        var items: [ChecklistItem] = []
        for (idx, line) in lines.enumerated() {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("- [x] ") || trimmed.hasPrefix("- [X] ") {
                items.append(ChecklistItem(lineIndex: idx, checked: true, text: String(trimmed.dropFirst(6))))
            } else if trimmed.hasPrefix("- [ ] ") {
                items.append(ChecklistItem(lineIndex: idx, checked: false, text: String(trimmed.dropFirst(6))))
            }
        }
        return items
    }

    private func toggleChecklistLine(at index: Int) {
        var lines = bodyMd.components(separatedBy: "\n")
        guard lines.indices.contains(index) else { return }
        if lines[index].contains("- [x] ") {
            lines[index] = lines[index].replacingOccurrences(of: "- [x] ", with: "- [ ] ")
        } else if lines[index].contains("- [X] ") {
            lines[index] = lines[index].replacingOccurrences(of: "- [X] ", with: "- [ ] ")
        } else if lines[index].contains("- [ ] ") {
            lines[index] = lines[index].replacingOccurrences(of: "- [ ] ", with: "- [x] ")
        }
        bodyMd = lines.joined(separator: "\n")
    }

    private func formatChip(_ label: String, action: @escaping () -> Void) -> some View {
        Button(label, action: action)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color.primary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .buttonStyle(.plain)
    }

    private func appendLine(_ prefix: String) {
        if bodyMd.isEmpty || bodyMd.hasSuffix("\n") {
            bodyMd.append(prefix)
        } else {
            bodyMd.append("\n\(prefix)")
        }
    }

    private func appendInline(_ snippet: String) {
        if bodyMd.isEmpty || bodyMd.hasSuffix(" ") || bodyMd.hasSuffix("\n") {
            bodyMd.append(snippet)
        } else {
            bodyMd.append(" \(snippet)")
        }
    }

    private func scheduleSave() {
        guard !isDeleted else { return }
        isDirty = true
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await persistCurrentDraft()
        }
    }

    private func flushSave() {
        saveTask?.cancel()
        guard !isDeleted, isDirty else { return }
        Task { await persistCurrentDraft() }
    }

    private func persistCurrentDraft() async {
        guard !isDeleted,
              let latest = store.state.activeNotes.first(where: { $0.id == note.id }) else {
            return
        }
        var updated = latest
        updated.title = title
        updated.bodyMd = bodyMd
        updated.folderId = folderId
        updated.tags = tagsText
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        isDirty = false
        await store.saveNote(updated)
    }
}
