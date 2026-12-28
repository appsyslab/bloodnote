import XCTest
@testable import CompanionCore

final class CompanionCoreTests: XCTestCase {
    private let engine = PureSwiftCompanionEngine()

    func testEngineVersionMatchesContract() {
        XCTAssertEqual(engine.version(), 1)
    }

    func testSeedWorkspacePopulatesAllEntities() throws {
        let cmd = try CommandEnvelope(
            type: .stateSeed,
            nowIso: "2026-12-26T06:00:00Z",
            deviceId: "test-mac",
            value: EmptyPayload()
        )
        let response = try engine.dispatch(state: AppState(), command: cmd)
        XCTAssertTrue(response.ok)
        XCTAssertFalse(response.state.activeFolders.isEmpty)
        XCTAssertFalse(response.state.activeNotes.isEmpty)
        XCTAssertFalse(response.state.activeHabits.isEmpty)
        XCTAssertFalse(response.state.activeTodoLists.isEmpty)
        XCTAssertFalse(response.state.activeTodos.isEmpty)
        XCTAssertNotNil(response.delta)
        XCTAssertEqual(response.habitStats.count, response.state.activeHabits.count)
    }

    func testNoteCRUDAndPinAndDeleteTombstone() throws {
        let state0 = AppState()
        let note = Note(id: "n-1", folderId: "f-1", title: "Alpha", bodyMd: "- [ ] First\n- [x] Second", tags: ["#Swift", "Notes"], pinned: false)

        let createResp = try engine.dispatch(
            state: state0,
            command: CommandEnvelope(type: .noteUpsert, nowIso: "2026-12-26T06:00:00Z", deviceId: "mac", value: note)
        )
        XCTAssertEqual(createResp.state.activeNotes.count, 1)
        XCTAssertEqual(createResp.state.activeNotes[0].tags, ["swift", "notes"])
        XCTAssertEqual(createResp.state.activeNotes[0].checklistProgress.completed, 1)
        XCTAssertEqual(createResp.state.activeNotes[0].checklistProgress.total, 2)

        let pinResp = try engine.dispatch(
            state: createResp.state,
            command: CommandEnvelope(type: .noteTogglePin, nowIso: "2026-12-26T06:01:00Z", deviceId: "mac", value: IDPayload(id: "n-1"))
        )
        XCTAssertTrue(pinResp.state.activeNotes[0].pinned)

        let delResp = try engine.dispatch(
            state: pinResp.state,
            command: CommandEnvelope(type: .noteDelete, nowIso: "2026-12-26T06:02:00Z", deviceId: "mac", value: IDPayload(id: "n-1"))
        )
        XCTAssertTrue(delResp.state.activeNotes.isEmpty)
        XCTAssertEqual(delResp.state.notes.count, 1)
        XCTAssertTrue(delResp.state.notes[0].deleted)
    }

    func testCRDTLWWMergenIsDeterministicAndIdempotent() throws {
        let base = Note(id: "n-merge", title: "Base", bodyMd: "v0", updatedAt: "2026-12-26T06:00:00Z", hlc: "2026-12-26T06:00:00Z#0001#a")
        let older = Note(id: "n-merge", title: "Older", bodyMd: "v1", updatedAt: "2026-12-26T06:01:00Z", hlc: "2026-12-26T06:01:00Z#0002#a")
        let newer = Note(id: "n-merge", title: "Newer", bodyMd: "v2", updatedAt: "2026-12-26T06:01:00Z", hlc: "2026-12-26T06:01:00Z#0002#b")

        let deltaOlder = DeltaEnvelope(hlc: older.hlc, entries: [.note(older)])
        let deltaNewer = DeltaEnvelope(hlc: newer.hlc, entries: [.note(newer)])

        // Order 1: older then newer
        let s1a = try engine.merge(localState: AppState(notes: [base]), remoteDelta: deltaOlder).state
        let s1b = try engine.merge(localState: s1a, remoteDelta: deltaNewer).state

        // Order 2: newer then older (commutativity)
        let s2a = try engine.merge(localState: AppState(notes: [base]), remoteDelta: deltaNewer).state
        let s2b = try engine.merge(localState: s2a, remoteDelta: deltaOlder).state

        XCTAssertEqual(s1b.notes.first?.title, "Newer")
        XCTAssertEqual(s2b.notes.first?.title, "Newer")

        // Idempotence: merging newer again changes nothing
        let s3 = try engine.merge(localState: s2b, remoteDelta: deltaNewer).state
        XCTAssertEqual(s3.notes, s2b.notes)
    }

    func testCRDTTombstoneWinsWhenHLCIsNewer() throws {
        let live = TodoItem(id: "t-1", listId: "l-1", text: "Buy milk", hlc: "2026-12-26T06:00:00Z#0001#a", deleted: false)
        let tombstone = TodoItem(id: "t-1", listId: "l-1", text: "Buy milk", hlc: "2026-12-26T06:05:00Z#0002#b", deleted: true)

        let merged = try engine.merge(
            localState: AppState(todos: [live]),
            remoteDelta: DeltaEnvelope(hlc: tombstone.hlc, entries: [.todo(tombstone)])
        ).state

        XCTAssertTrue(merged.activeTodos.isEmpty)
        XCTAssertEqual(merged.todos.first?.deleted, true)
    }

    func testDailyHabitStreakAndCompletionRate30d() throws {
        let habit = Habit(id: "h-daily", name: "Run", cadence: .daily)
        let today = "2026-12-26"
        var logs: [HabitLog] = []
        // 5 consecutive days ending today + an older 2-day run
        for offset in [-4, -3, -2, -1, 0, -20, -19] {
            if let d = DateKeys.addingDays(offset, to: today) {
                logs.append(HabitLog(habitId: habit.id, dayKey: d, count: 1))
            }
        }
        let stats = try engine.habitStats(state: AppState(habits: [habit], habitLogs: logs), todayKey: today)
        XCTAssertEqual(stats.count, 1)
        XCTAssertEqual(stats[0].currentStreak, 5)
        XCTAssertEqual(stats[0].bestStreak, 5)
        XCTAssertTrue(stats[0].completedToday)
        XCTAssertEqual(stats[0].totalCompletions, 7)
        XCTAssertEqual(stats[0].completionRate30d, 7.0 / 30.0, accuracy: 0.001)
    }

    func testWeekdayHabitStreakBridgesWeekend() throws {
        let habit = Habit(id: "h-wd", name: "Deep Work", cadence: .weekdays)
        // Monday 2026-12-28; previous weekdays are Fri 2026-12-25 and Thu 2026-12-24
        let logs = [
            HabitLog(habitId: habit.id, dayKey: "2026-12-24", count: 1),
            HabitLog(habitId: habit.id, dayKey: "2026-12-25", count: 1),
            HabitLog(habitId: habit.id, dayKey: "2026-12-28", count: 1)
        ]
        let stats = try engine.habitStats(state: AppState(habits: [habit], habitLogs: logs), todayKey: "2026-12-28")
        XCTAssertEqual(stats[0].currentStreak, 3)
        XCTAssertEqual(stats[0].bestStreak, 3)
    }

    func testSearchMatchesTitleBodyTagsAndTodos() throws {
        let state = AppState(
            notes: [
                Note(id: "n1", title: "CRDT Notes", bodyMd: "Convergent state", tags: ["sync"]),
                Note(id: "n2", title: "Grocery", bodyMd: "Oat milk and espresso", tags: ["home"])
            ],
            todos: [
                TodoItem(id: "t1", listId: "l1", text: "Test sync server"),
                TodoItem(id: "t2", listId: "l1", text: "Walk the dog")
            ]
        )

        let res = try engine.search(state: state, query: "SYNC")
        XCTAssertEqual(res.notes.map(\.id), ["n1"])
        XCTAssertEqual(res.todos.map(\.id), ["t1"])
    }

    @MainActor
    func testStoreFolderRenameDeleteAndViewAwareNoteCreation() async {
        let store = CompanionStore(engine: engine, storage: nil, deviceId: "qa-mac")
        await store.createFolder(name: "Scratch")
        guard let folder = store.state.activeFolders.first(where: { $0.name == "Scratch" }) else {
            return XCTFail("Expected created folder")
        }

        store.selectedView = .folder(folder.id)
        await store.createNote()
        let noteId = store.selectedNoteId
        XCTAssertEqual(store.selectedNote?.folderId, folder.id)

        await store.renameFolder(id: folder.id, name: "Archive")
        XCTAssertEqual(store.state.activeFolders.first(where: { $0.id == folder.id })?.name, "Archive")

        await store.deleteFolder(id: folder.id)
        XCTAssertNil(store.state.activeFolders.first(where: { $0.id == folder.id }))
        XCTAssertEqual(store.selectedView, .allNotes)
        XCTAssertNil(store.state.activeNotes.first(where: { $0.id == noteId })?.folderId)

        // Creating inside Pinned pins the new note; inside a Tag applies the tag.
        store.selectedView = .pinned
        await store.createNote()
        XCTAssertEqual(store.selectedNote?.pinned, true)

        store.selectedView = .tag("focus")
        await store.createNote()
        XCTAssertEqual(store.selectedNote?.tags, ["focus"])
    }

    func testFractionalIndexBetweenMaintainsStrictOrdering() {
        let first = FractionalIndex.between(nil, nil)
        XCTAssertEqual(first, "a0")

        let second = FractionalIndex.between(first, nil)
        XCTAssertLessThan(first, second)

        let mid = FractionalIndex.between(first, second)
        XCTAssertLessThan(first, mid)
        XCTAssertLessThan(mid, second)

        let mid2 = FractionalIndex.between(first, mid)
        XCTAssertLessThan(first, mid2)
        XCTAssertLessThan(mid2, mid)

        let seq = FractionalIndex.sequence(count: 10)
        XCTAssertEqual(seq.count, 10)
        for i in 0..<(seq.count - 1) {
            XCTAssertLessThan(seq[i], seq[i + 1])
        }
    }

    @MainActor
    func testStoreReorderTodoUsesFractionalIndex() async {
        let store = CompanionStore(engine: engine, storage: nil, deviceId: "qa-mac")
        await store.createTodoList(name: "Order")
        guard let listId = store.selectedTodoListId else { return XCTFail("Missing list") }

        await store.addTodo(listId: listId, text: "A")
        await store.addTodo(listId: listId, text: "B")
        await store.addTodo(listId: listId, text: "C")

        let items = store.todos(inList: listId)
        XCTAssertEqual(items.count, 3)

        // Assign explicit fractional keys and move C between A and B.
        var a = items[0]; a.sortKey = "a0"
        var b = items[1]; b.sortKey = "a1"
        var c = items[2]; c.sortKey = "a2"
        await store.updateTodo(a)
        await store.updateTodo(b)
        await store.updateTodo(c)

        await store.reorderTodo(id: c.id, after: "a0", before: "a1")
        let reordered = store.todos(inList: listId)
        XCTAssertEqual(reordered.map(\.text), ["A", "C", "B"])
    }
}
