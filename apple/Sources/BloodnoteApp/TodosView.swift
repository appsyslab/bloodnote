import SwiftUI
import CompanionCore

struct TodoListsColumn: View {
    @Bindable var store: CompanionStore
    @State private var showNewListAlert = false
    @State private var newListName = ""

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
        .alert("New List", isPresented: $showNewListAlert) {
            TextField("List name", text: $newListName)
            Button("Create") {
                let name = newListName
                Task { await store.createTodoList(name: name) }
            }
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct TodosView: View {
    @Bindable var store: CompanionStore
    @State private var newTodoText = ""
    @State private var newPriority: TodoPriority = .none
    @State private var includeDueToday = false

    private var activeList: TodoList? {
        guard let id = store.selectedTodoListId else { return store.state.activeTodoLists.first }
        return store.state.activeTodoLists.first(where: { $0.id == id }) ?? store.state.activeTodoLists.first
    }

    var body: some View {
        if let list = activeList {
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

                Divider()

                List {
                    ForEach(store.todos(inList: list.id)) { item in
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
                        .contextMenu {
                            Button("Delete", role: .destructive) {
                                Task { await store.deleteTodo(id: item.id) }
                            }
                        }
                    }
                }
                .listStyle(.inset)
            }
            .navigationTitle(list.name)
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
