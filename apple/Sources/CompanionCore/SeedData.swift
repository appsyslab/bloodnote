import Foundation

public enum SeedData {
    public static func initialState(nowIso: String, deviceId: String, startingClock: UInt64 = 1) -> AppState {
        var clock = startingClock
        func nextHLC() -> String {
            let hlc = HLC.make(iso: nowIso, counter: clock, deviceId: deviceId)
            clock += 1
            return hlc
        }

        let today = DateKeys.dayKey(fromISO: nowIso)

        let fPersonal = Folder(id: "folder-personal", name: "Personal", icon: "person.fill", sortOrder: 0, updatedAt: nowIso, hlc: nextHLC())
        let fWork = Folder(id: "folder-work", name: "Work", icon: "briefcase.fill", sortOrder: 1, updatedAt: nowIso, hlc: nextHLC())
        let fIdeas = Folder(id: "folder-ideas", name: "Ideas", icon: "lightbulb.fill", sortOrder: 2, updatedAt: nowIso, hlc: nextHLC())

        let noteWelcome = Note(
            id: "note-welcome",
            folderId: fPersonal.id,
            title: "Welcome to Bloodnote",
            bodyMd: """
            # Local-first notes, habits & lists

            Bloodnote runs a pure hexagonal core with deterministic **LWW-Element-Set** conflict resolution across macOS, iOS, and Web.

            ## Quick Checklist
            - [x] Offline-first SQLite WAL persistence
            - [x] End-to-end encrypted AES-GCM sync
            - [ ] Try checking off a habit today
            - [ ] Create a note with #tags
            """,
            tags: ["welcome", "architecture"],
            pinned: true,
            updatedAt: nowIso,
            hlc: nextHLC()
        )

        let noteArch = Note(
            id: "note-arch",
            folderId: fWork.id,
            title: "Sync Protocol Notes",
            bodyMd: """
            Every mutation is stamped with a Hybrid Logical Clock (`ISO#seq#device`).

            - [x] Coarse-grained JSON commands over C-ABI
            - [ ] Link `libcompanion_core.a` once built
            - [ ] Verify SSE relay convergence
            """,
            tags: ["blood", "sync"],
            pinned: true,
            updatedAt: nowIso,
            hlc: nextHLC()
        )

        let noteReading = Note(
            id: "note-reading",
            folderId: fIdeas.id,
            title: "Reading Queue",
            bodyMd: """
            - [ ] Designing Data-Intensive Applications
            - [x] A Philosophy of Software Design
            - [ ] Local-First Software (Ink & Switch)
            """,
            tags: ["reading", "ideas"],
            pinned: false,
            updatedAt: nowIso,
            hlc: nextHLC()
        )

        let hWalk = Habit(id: "habit-walk", name: "Morning Walk", icon: "figure.walk", color: "green", cadence: .daily, targetPerPeriod: 1, updatedAt: nowIso, hlc: nextHLC())
        let hRead = Habit(id: "habit-read", name: "Read 20 Pages", icon: "book.fill", color: "indigo", cadence: .daily, targetPerPeriod: 1, updatedAt: nowIso, hlc: nextHLC())
        let hDeep = Habit(id: "habit-deep", name: "Deep Work Block", icon: "brain.head.profile", color: "orange", cadence: .weekdays, targetPerPeriod: 1, updatedAt: nowIso, hlc: nextHLC())
        let hStretch = Habit(id: "habit-stretch", name: "Evening Stretch", icon: "sparkles", color: "teal", cadence: .daily, targetPerPeriod: 1, updatedAt: nowIso, hlc: nextHLC())

        var logs: [HabitLog] = []
        // Give Morning Walk a 6-day streak ending today
        for offset in stride(from: -5, through: 0, by: 1) {
            if let dk = DateKeys.addingDays(offset, to: today) {
                logs.append(HabitLog(habitId: hWalk.id, dayKey: dk, count: 1, updatedAt: nowIso, hlc: nextHLC()))
            }
        }
        // Give Read 20 Pages scattered recent completions
        for offset in [-10, -8, -6, -4, -3, -2, -1] {
            if let dk = DateKeys.addingDays(offset, to: today) {
                logs.append(HabitLog(habitId: hRead.id, dayKey: dk, count: 1, updatedAt: nowIso, hlc: nextHLC()))
            }
        }
        // Deep Work Block on recent days
        for offset in [-5, -4, -2, -1, 0] {
            if let dk = DateKeys.addingDays(offset, to: today) {
                logs.append(HabitLog(habitId: hDeep.id, dayKey: dk, count: 1, updatedAt: nowIso, hlc: nextHLC()))
            }
        }
        // Evening Stretch on a few days
        for offset in [-9, -7, -3, -1] {
            if let dk = DateKeys.addingDays(offset, to: today) {
                logs.append(HabitLog(habitId: hStretch.id, dayKey: dk, count: 1, updatedAt: nowIso, hlc: nextHLC()))
            }
        }

        let listInbox = TodoList(id: "list-inbox", name: "Inbox", icon: "tray.fill", color: "blue", sortOrder: 0, updatedAt: nowIso, hlc: nextHLC())
        let listGroceries = TodoList(id: "list-groceries", name: "Groceries", icon: "cart.fill", color: "green", sortOrder: 1, updatedAt: nowIso, hlc: nextHLC())
        let listLaunch = TodoList(id: "list-launch", name: "Release Checklist", icon: "rocket.fill", color: "purple", sortOrder: 2, updatedAt: nowIso, hlc: nextHLC())

        let todos: [TodoItem] = [
            TodoItem(listId: listInbox.id, text: "Test sync across Mac and Web", done: false, priority: .high, dueDay: today, sortOrder: 0, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listInbox.id, text: "Review PR for C-ABI exports", done: false, priority: .medium, dueDay: DateKeys.addingDays(1, to: today), sortOrder: 1, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listInbox.id, text: "Archive completed sprint notes", done: true, priority: .low, dueDay: nil, sortOrder: 2, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listGroceries.id, text: "Coffee beans", done: false, priority: .medium, dueDay: today, sortOrder: 0, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listGroceries.id, text: "Oat milk", done: false, priority: .none, dueDay: nil, sortOrder: 1, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listGroceries.id, text: "Avocados", done: true, priority: .none, dueDay: nil, sortOrder: 2, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listLaunch.id, text: "Build libcompanion_core.a for arm64", done: false, priority: .high, dueDay: DateKeys.addingDays(2, to: today), sortOrder: 0, updatedAt: nowIso, hlc: nextHLC()),
            TodoItem(listId: listLaunch.id, text: "Verify AES-GCM relay round-trip", done: true, priority: .high, dueDay: today, sortOrder: 1, updatedAt: nowIso, hlc: nextHLC())
        ]

        return AppState(
            folders: [fPersonal, fWork, fIdeas],
            notes: [noteWelcome, noteArch, noteReading],
            habits: [hWalk, hRead, hDeep, hStretch],
            habitLogs: logs,
            todoLists: [listInbox, listGroceries, listLaunch],
            todos: todos,
            clock: clock
        )
    }
}
