import SwiftUI
import CompanionCore

struct TodoListsColumn: View {
    @Bindable var store: CompanionStore
    @State private var showNewListAlert = false
    @State private var newListName = ""
    @State private var renamingList: TodoList?
    @State private var renameListName = ""

    var body: some View {
        List(selection: $store.selectedTodoListId) {
            ForEach(store.state.activeTodoLists) { list in
                HStack {
                    Image(systemName: list.icon)
                        .foregroundStyle(AppTheme.namedColor(list.color))
                        .frame(width: 22)
                    Text(list.name)
                    Spacer()
                    let remaining = store.incompleteTodoCount(inList: list.id)
                    if remaining > 0 {
                        Text("\(remaining)")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
                .tag(list.id)
                .contextMenu {
                    Button("Rename List") {
                        renamingList = list
                        renameListName = list.name
                    }
                    Divider()
                    Button("Delete List", role: .destructive) {
                        Task { await store.deleteTodoList(id: list.id) }
                    }
                }
            }
        }
        .navigationTitle("Lists")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    newListName = ""
                    showNewListAlert = true
                } label: {
                    Label("New List", systemImage: "plus")
                }
            }
        }
        .overlay {
            if store.state.activeTodoLists.isEmpty {
                ContentUnavailableView {
                    Label("No Lists", systemImage: "checklist")
                } description: {
                    Text("Create a list to organize your tasks.")
                } actions: {
                    Button("New List") {
                        newListName = ""
                        showNewListAlert = true
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
        }
        .alert("New List", isPresented: $showNewListAlert) {
            TextField("List name", text: $newListName)
            Button("Create") {
                let name = newListName
                Task { await store.createTodoList(name: name) }
            }
            .disabled(newListName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
        .alert("Rename List", isPresented: Binding(
            get: { renamingList != nil },
            set: { if !$0 { renamingList = nil } }
        )) {
            TextField("List name", text: $renameListName)
            Button("Rename") {
                if let list = renamingList {
                    let name = renameListName
                    Task { await store.renameTodoList(id: list.id, name: name) }
                }
                renamingList = nil
            }
            .disabled(renameListName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) { renamingList = nil }
        }
    }
}

private enum TodoFilter: String, CaseIterable, Identifiable {
    case all = "All"
    case active = "Active"
    case done = "Done"
    var id: String { rawValue }
}

struct TodosView: View {
    @Bindable var store: CompanionStore
    @State private var newTodoText = ""
    @State private var newPriority: TodoPriority = .none
    @State private var includeDueToday = false
    @State private var filter: TodoFilter = .all
    @State private var editingTodo: TodoItem?

    private var activeList: TodoList? {
        guard let id = store.selectedTodoListId else { return store.state.activeTodoLists.first }
        return store.state.activeTodoLists.first(where: { $0.id == id }) ?? store.state.activeTodoLists.first
    }

    private func filteredTodos(in listId: String) -> [TodoItem] {
        let items = store.todos(inList: listId)
        switch filter {
        case .all: return items
        case .active: return items.filter { !$0.done }
        case .done: return items.filter(\.done)
        }
    }

    var body: some View {
        if let list = activeList {
            let displayed = filteredTodos(in: list.id)
            VStack(spacing: 0) {
                // Quick-add bar
                HStack(spacing: 10) {
                    TextField("Add a task to \(list.name)…", text: $newTodoText)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { submitTodo(listId: list.id) }

                    Picker("Priority", selection: $newPriority) {
                        ForEach(TodoPriority.allCases) { p in
                            Text(p.label).tag(p)
                        }
                    }
                    .labelsHidden()
                    .frame(width: 100)

                    Toggle("Today", isOn: $includeDueToday)
                        .toggleStyle(.button)
                        .help("Set due date to today")

                    Button("Add") {
                        submitTodo(listId: list.id)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(newTodoText.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                .padding(16)

                HStack {
                    Picker("Filter", selection: $filter) {
                        ForEach(TodoFilter.allCases) { f in
                            Text(f.rawValue).tag(f)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .frame(maxWidth: 220)
                    Spacer()
                    let remaining = store.incompleteTodoCount(inList: list.id)
                    Text("\(remaining) remaining")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 10)

                Divider()

                List {
                    ForEach(displayed) { item in
                        HStack(spacing: 12) {
                            Button {
                                Task { await store.toggleTodo(id: item.id) }
                            } label: {
                                Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                                    .font(.title3)
                                    .foregroundStyle(item.done ? .green : AppTheme.priorityColor(item.priority))
                            }
                            .buttonStyle(.plain)

                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.text)
                                    .strikethrough(item.done)
                                    .foregroundStyle(item.done ? .secondary : .primary)

                                HStack(spacing: 8) {
                                    if item.priority != .none {
                                        Text(item.priority.label.uppercased())
                                            .font(.caption2.weight(.bold))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1)
                                            .background(AppTheme.priorityColor(item.priority).opacity(0.14))
                                            .foregroundStyle(AppTheme.priorityColor(item.priority))
                                            .clipShape(Capsule())
                                    }

                                    if let due = item.dueDay {
                                        Label(due, systemImage: "calendar")
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                            Spacer()
                        }
                        .padding(.vertical, 4)
                        .contentShape(Rectangle())
                        .contextMenu {
                            Button("Edit…") { editingTodo = item }
                            Button(item.done ? "Mark Active" : "Mark Done") {
                                Task { await store.toggleTodo(id: item.id) }
                            }
                            Divider()
                            Button("Delete", role: .destructive) {
                                Task { await store.deleteTodo(id: item.id) }
                            }
                        }
                    }
                }
                .listStyle(.inset)
                .overlay {
                    if displayed.isEmpty {
                        ContentUnavailableView {
                            Label(filter == .done ? "No Completed Tasks" : "All Clear", systemImage: "checkmark.circle")
                        } description: {
                            Text(filter == .done ? "Completed tasks will appear here." : "Add a task above to get started.")
                        }
                    }
                }
            }
            .navigationTitle(list.name)
            .searchable(text: $store.searchQuery, prompt: "Search tasks")
            .sheet(item: $editingTodo) { item in
                EditTodoSheet(item: item) { updated in
                    Task { await store.updateTodo(updated) }
                }
            }
        } else {
            ContentUnavailableView("No Todo List", systemImage: "checklist", description: Text("Create a list to start tracking tasks."))
        }
    }

    private func submitTodo(listId: String) {
        let text = newTodoText
        let priority = newPriority
        let due = includeDueToday ? DateKeys.todayUTC() : nil
        newTodoText = ""
        Task {
            await store.addTodo(listId: listId, text: text, priority: priority, dueDay: due)
        }
    }
}

private struct EditTodoSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var priority: TodoPriority
    @State private var hasDueDate: Bool
    @State private var dueDay: String
    let original: TodoItem
    let onSave: (TodoItem) -> Void

    init(item: TodoItem, onSave: @escaping (TodoItem) -> Void) {
        self.original = item
        self.onSave = onSave
        _text = State(initialValue: item.text)
        _priority = State(initialValue: item.priority)
        _hasDueDate = State(initialValue: item.dueDay != nil)
        _dueDay = State(initialValue: item.dueDay ?? DateKeys.todayUTC())
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Task", text: $text)
                Picker("Priority", selection: $priority) {
                    ForEach(TodoPriority.allCases) { p in
                        Text(p.label).tag(p)
                    }
                }
                Toggle("Due Date", isOn: $hasDueDate)
                if hasDueDate {
                    TextField("YYYY-MM-DD", text: $dueDay)
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Edit Task")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        var updated = original
                        updated.text = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        updated.priority = priority
                        updated.dueDay = hasDueDate ? dueDay.trimmingCharacters(in: .whitespacesAndNewlines) : nil
                        onSave(updated)
                        dismiss()
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .frame(minWidth: 340, minHeight: 240)
    }
}
