import Foundation
import Observation

// MARK: - Host Ports (Hexagonal Architecture)

public struct OutboxDeltaRecord: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(rowId)" }
    public var rowId: Int64
    public var hlc: String
    public var delta: DeltaEnvelope
    public var synced: Bool

    public init(rowId: Int64, hlc: String, delta: DeltaEnvelope, synced: Bool) {
        self.rowId = rowId
        self.hlc = hlc
        self.delta = delta
        self.synced = synced
    }
}

public protocol StoragePort: Sendable {
    func loadSnapshot() async throws -> AppState?
    func saveSnapshot(_ state: AppState) async throws
    func appendOutbox(delta: DeltaEnvelope) async throws -> Int64
    func pendingOutbox() async throws -> [OutboxDeltaRecord]
    func markOutboxSynced(rowIds: [Int64]) async throws
    func loadCursor(for spaceId: String) async throws -> Int64
    func saveCursor(_ seq: Int64, for spaceId: String) async throws
}

public enum SyncConnectionState: Equatable, Sendable {
    case localOnly
    case connecting
    case connected
    case syncing
    case error(String)

    public var label: String {
        switch self {
        case .localOnly: return "Local Only"
        case .connecting: return "Connecting…"
        case .connected: return "Synced"
        case .syncing: return "Syncing…"
        case .error(let msg): return "Offline (\(msg))"
        }
    }
}

public protocol SyncPort: Sendable {
    func push(delta: DeltaEnvelope, deviceId: String) async throws -> Int64
    func pull(since seq: Int64) async throws -> (latestSeq: Int64, deltas: [DeltaEnvelope])
}

// MARK: - Navigation Types

public enum SmartView: Hashable, Sendable {
    case allNotes
    case pinned
    case habits
    case todos
    case folder(String)
    case tag(String)
}

// MARK: - @Observable @MainActor Store

@Observable
@MainActor
public final class CompanionStore {
    public private(set) var state: AppState = AppState()
    public private(set) var habitStatsById: [String: HabitStats] = [:]
    public private(set) var pendingOutboxCount: Int = 0
    public private(set) var syncState: SyncConnectionState = .localOnly
    public private(set) var lastError: String?

    public var selectedView: SmartView = .allNotes
    public var selectedNoteId: String?
    public var selectedTodoListId: String?
    public var searchQuery: String = ""

    public let engine: any CompanionCoreEngine
    public let storage: (any StoragePort)?
    public let deviceId: String
    public var syncPort: (any SyncPort)?

    public var activeEngineName: String { engine.engineName }
    public var engineVersion: Int32 { engine.version() }

    public init(
        engine: any CompanionCoreEngine = CompanionEngineFactory.makeDefault(),
        storage: (any StoragePort)? = nil,
        syncPort: (any SyncPort)? = nil,
        deviceId: String = CompanionStore.defaultDeviceId()
    ) {
        self.engine = engine
        self.storage = storage
        self.syncPort = syncPort
        self.deviceId = deviceId
    }

    public static func defaultDeviceId() -> String {
        #if os(macOS)
        return "mac-\(Host.current().localizedName?.replacingOccurrences(of: " ", with: "-").lowercased() ?? "local")"
        #else
        return "ios-\(UUID().uuidString.prefix(8).lowercased())"
        #endif
    }

    // MARK: - Lifecycle

    public func bootstrap() async {
        do {
            if let storage, let loaded = try await storage.loadSnapshot() {
                state = loaded
                let pending = try await storage.pendingOutbox()
                pendingOutboxCount = pending.count
                try refreshHabitStats()
            } else {
                try await dispatch(type: .stateSeed, value: EmptyPayload())
            }
            if selectedNoteId == nil {
                selectedNoteId = state.activeNotes.first?.id
            }
            if selectedTodoListId == nil {
                selectedTodoListId = state.activeTodoLists.first?.id
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    // MARK: - Core Dispatch & Merge

    @discardableResult
    public func dispatch<T: Encodable>(type: CommandType, value: T, nowIso: String = DateKeys.isoUTC()) async throws -> ResponseEnvelope {
        let cmd = try CommandEnvelope(type: type, nowIso: nowIso, deviceId: deviceId, value: value)
        let response = try engine.dispatch(state: state, command: cmd)
        state = response.state
        updateStatsIndex(response.habitStats)
        lastError = response.error

        var outboxRowId: Int64?
        if let storage {
            try await storage.saveSnapshot(state)
            if let delta = response.delta {
                outboxRowId = try await storage.appendOutbox(delta: delta)
                pendingOutboxCount = try await storage.pendingOutbox().count
            }
        }

        if let syncPort, let delta = response.delta {
            let capturedRowId = outboxRowId
            Task { [weak self] in
                await self?.tryPushDelta(delta, outboxRowId: capturedRowId, using: syncPort)
            }
        }

        return response
    }

    public func mergeRemoteDelta(_ delta: DeltaEnvelope) async {
        do {
            let response = try engine.merge(localState: state, remoteDelta: delta)
            state = response.state
            updateStatsIndex(response.habitStats)
            if let storage {
                try await storage.saveSnapshot(state)
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func syncNow(spaceId: String) async {
        guard let syncPort else {
            syncState = .localOnly
            return
        }
        syncState = .syncing
        do {
            // 1. Push pending outbox
            if let storage {
                let pending = try await storage.pendingOutbox()
                var syncedIds: [Int64] = []
                for rec in pending {
                    _ = try await syncPort.push(delta: rec.delta, deviceId: deviceId)
                    syncedIds.append(rec.rowId)
                }
                if !syncedIds.isEmpty {
                    try await storage.markOutboxSynced(rowIds: syncedIds)
                }
                pendingOutboxCount = try await storage.pendingOutbox().count
            }

            // 2. Pull remote deltas since cursor
            let since = (try await storage?.loadCursor(for: spaceId)) ?? 0
            let pulled = try await syncPort.pull(since: since)
            for delta in pulled.deltas {
                await mergeRemoteDelta(delta)
            }
            if pulled.latestSeq > since {
                try await storage?.saveCursor(pulled.latestSeq, for: spaceId)
            }
            syncState = .connected
            lastError = nil
        } catch {
            syncState = .error(error.localizedDescription)
            lastError = error.localizedDescription
        }
    }

    public func disconnectSync() {
        syncPort = nil
        syncState = .localOnly
        lastError = nil
    }

    public func clearError() {
        lastError = nil
    }

    public func setSyncConnectionState(_ newState: SyncConnectionState) {
        syncState = newState
    }

    public func syncSelectionToView() {
        let visible = filteredNotes
        if let current = selectedNoteId, visible.contains(where: { $0.id == current }) {
            return
        }
        selectedNoteId = visible.first?.id
    }

    // MARK: - Filtered Views

    public var filteredNotes: [Note] {
        let base: [Note]
        if searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            base = state.activeNotes
        } else {
            base = (try? engine.search(state: state, query: searchQuery).notes) ?? state.activeNotes
        }

        switch selectedView {
        case .pinned:
            return base.filter(\.pinned)
        case .folder(let folderId):
            return base.filter { $0.folderId == folderId }
        case .tag(let tag):
            return base.filter { $0.tags.contains { $0.lowercased() == tag.lowercased() } }
        default:
            return base
        }
    }

    public var selectedNote: Note? {
        guard let id = selectedNoteId else { return nil }
        return state.activeNotes.first { $0.id == id }
    }

    public func todos(inList listId: String) -> [TodoItem] {
        let base: [TodoItem]
        if searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            base = state.activeTodos
        } else {
            base = (try? engine.search(state: state, query: searchQuery).todos) ?? state.activeTodos
        }
        return base.filter { $0.listId == listId }
    }

    public func isHabitCompleted(_ habitId: String, on dayKey: String) -> Bool {
        state.habitLogs.contains {
            !$0.deleted && $0.habitId == habitId && $0.dayKey == dayKey && $0.count > 0
        }
    }

    public func noteCount(inFolder folderId: String) -> Int {
        state.activeNotes.filter { $0.folderId == folderId }.count
    }

    public func incompleteTodoCount(inList listId: String) -> Int {
        state.activeTodos.filter { $0.listId == listId && !$0.done }.count
    }

    // MARK: - Convenience Actions

    public func createNote(folderId: String? = nil) async {
        let targetFolder: String?
        if let folderId {
            targetFolder = folderId
        } else if case .folder(let activeId) = selectedView {
            targetFolder = activeId
        } else {
            targetFolder = state.activeFolders.first?.id
        }

        let initialPinned: Bool
        let initialTags: [String]
        if case .pinned = selectedView {
            initialPinned = true
            initialTags = []
        } else if case .tag(let tag) = selectedView {
            initialPinned = false
            initialTags = [tag]
        } else {
            initialPinned = false
            initialTags = []
        }

        let note = Note(
            folderId: targetFolder,
            title: "Untitled Note",
            bodyMd: "- [ ] ",
            tags: initialTags,
            pinned: initialPinned
        )
        do {
            try await dispatch(type: .noteUpsert, value: note)
            selectedNoteId = note.id
            if selectedView == .habits || selectedView == .todos {
                selectedView = .allNotes
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func saveNote(_ note: Note) async {
        do {
            try await dispatch(type: .noteUpsert, value: note)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func togglePin(noteId: String) async {
        do {
            try await dispatch(type: .noteTogglePin, value: IDPayload(id: noteId))
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func deleteNote(noteId: String) async {
        do {
            try await dispatch(type: .noteDelete, value: IDPayload(id: noteId))
            if selectedNoteId == noteId {
                selectedNoteId = filteredNotes.first?.id
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func createFolder(name: String, icon: String = "folder.fill") async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let folder = Folder(name: trimmed, icon: icon, sortOrder: state.activeFolders.count)
        do {
            try await dispatch(type: .folderUpsert, value: folder)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func renameFolder(id: String, name: String) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              var folder = state.activeFolders.first(where: { $0.id == id }) else { return }
        folder.name = trimmed
        do {
            try await dispatch(type: .folderUpsert, value: folder)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func deleteFolder(id: String) async {
        do {
            // Unassign notes in this folder so they don't reference a tombstoned folder.
            for var note in state.activeNotes where note.folderId == id {
                note.folderId = nil
                try await dispatch(type: .noteUpsert, value: note)
            }
            try await dispatch(type: .folderDelete, value: IDPayload(id: id))
            if selectedView == .folder(id) {
                selectedView = .allNotes
                syncSelectionToView()
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func createHabit(name: String, icon: String, color: String, cadence: HabitCadence) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let habit = Habit(name: trimmed, icon: icon, color: color, cadence: cadence)
        do {
            try await dispatch(type: .habitUpsert, value: habit)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func toggleHabit(_ habitId: String, on dayKey: String = DateKeys.todayUTC()) async {
        do {
            try await dispatch(type: .habitToggleLog, value: HabitToggleLogPayload(habitId: habitId, dayKey: dayKey))
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func deleteHabit(_ habitId: String) async {
        do {
            try await dispatch(type: .habitDelete, value: IDPayload(id: habitId))
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func createTodoList(name: String, icon: String = "list.bullet", color: String = "blue") async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let list = TodoList(name: trimmed, icon: icon, color: color, sortOrder: state.activeTodoLists.count)
        do {
            try await dispatch(type: .todoListUpsert, value: list)
            selectedTodoListId = list.id
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func renameTodoList(id: String, name: String) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              var list = state.activeTodoLists.first(where: { $0.id == id }) else { return }
        list.name = trimmed
        do {
            try await dispatch(type: .todoListUpsert, value: list)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func deleteTodoList(id: String) async {
        do {
            try await dispatch(type: .todoListDelete, value: IDPayload(id: id))
            if selectedTodoListId == id {
                selectedTodoListId = state.activeTodoLists.first?.id
            }
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func updateTodo(_ item: TodoItem) async {
        do {
            try await dispatch(type: .todoUpsert, value: item)
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// Single-row fractional-index reorder: computes a lexicographic `sortKey` strictly
    /// between `after` and `before` and updates only the moved item.
    public func reorderTodo(id: String, after: String?, before: String?) async {
        guard var item = state.activeTodos.first(where: { $0.id == id }) else { return }
        item.sortKey = FractionalIndex.between(after, before)
        await updateTodo(item)
    }

    public func addTodo(listId: String, text: String, priority: TodoPriority = .none, dueDay: String? = nil) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let count = state.activeTodos.filter { $0.listId == listId }.count
        let item = TodoItem(listId: listId, text: trimmed, priority: priority, dueDay: dueDay, sortOrder: count)
        do {
            try await dispatch(type: .todoUpsert, value: item)
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func toggleTodo(id: String) async {
        do {
            try await dispatch(type: .todoToggleDone, value: IDPayload(id: id))
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func deleteTodo(id: String) async {
        do {
            try await dispatch(type: .todoDelete, value: IDPayload(id: id))
        } catch {
            lastError = error.localizedDescription
        }
    }

    // MARK: - Private

    private func refreshHabitStats() throws {
        let stats = try engine.habitStats(state: state, todayKey: DateKeys.todayUTC())
        updateStatsIndex(stats)
    }

    private func updateStatsIndex(_ stats: [HabitStats]) {
        var map: [String: HabitStats] = [:]
        for s in stats {
            map[s.habitId] = s
        }
        habitStatsById = map
    }

    private func tryPushDelta(_ delta: DeltaEnvelope, outboxRowId: Int64?, using port: any SyncPort) async {
        do {
            syncState = .syncing
            _ = try await port.push(delta: delta, deviceId: deviceId)
            if let storage, let outboxRowId {
                try? await storage.markOutboxSynced(rowIds: [outboxRowId])
                pendingOutboxCount = (try? await storage.pendingOutbox().count) ?? pendingOutboxCount
            }
            syncState = .connected
        } catch {
            syncState = .error("queued")
        }
    }
}
