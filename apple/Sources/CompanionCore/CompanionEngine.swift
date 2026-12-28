import Foundation
#if WITH_BLOOD_CORE
import CCompanionCore
#endif

public enum CompanionEngineError: Error, LocalizedError, Sendable {
    case invalidInput(String)
    case bufferTooSmall
    case invalidCommand(String)
    case encodingFailed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidInput(let msg): return "Invalid input: \(msg)"
        case .bufferTooSmall: return "C-ABI output buffer too small"
        case .invalidCommand(let msg): return "Invalid command: \(msg)"
        case .encodingFailed(let msg): return "Serialization failed: \(msg)"
        }
    }
}

/// Coarse-grained stateless engine boundary matching CONTRACT.md.
/// Both the Blood C-ABI bridge and the pure-Swift fallback implement this protocol.
public protocol CompanionCoreEngine: Sendable {
    var engineName: String { get }
    func version() -> Int32
    func dispatch(state: AppState, command: CommandEnvelope) throws -> ResponseEnvelope
    func merge(localState: AppState, remoteDelta: DeltaEnvelope) throws -> ResponseEnvelope
    func search(state: AppState, query: String) throws -> SearchResults
    func habitStats(state: AppState, todayKey: String) throws -> [HabitStats]
}

// MARK: - Default Engine Factory

public enum CompanionEngineFactory {
    public static func makeDefault() -> any CompanionCoreEngine {
        #if WITH_BLOOD_CORE
        return BloodCABICompanionEngine()
        #else
        return PureSwiftCompanionEngine()
        #endif
    }
}

// MARK: - Blood C-ABI Bridge (enabled with -DWITH_BLOOD_CORE)

#if WITH_BLOOD_CORE
public struct BloodCABICompanionEngine: CompanionCoreEngine {
    public let engineName = "Blood C-ABI v1"

    public init() {}

    public func version() -> Int32 {
        companion_version()
    }

    public func dispatch(state: AppState, command: CommandEnvelope) throws -> ResponseEnvelope {
        let encoder = JSONEncoder()
        let stateData = try encoder.encode(state)
        let cmdData = try encoder.encode(command)
        let outData = try callABI(initialCapacity: max(64 * 1024, stateData.count * 2)) { outPtr, outCap in
            stateData.withUnsafeBytes { sBuf in
                cmdData.withUnsafeBytes { cBuf in
                    companion_dispatch(
                        sBuf.bindMemory(to: UInt8.self).baseAddress,
                        stateData.count,
                        cBuf.bindMemory(to: UInt8.self).baseAddress,
                        cmdData.count,
                        outPtr,
                        outCap
                    )
                }
            }
        }
        return try JSONDecoder().decode(ResponseEnvelope.self, from: outData)
    }

    public func merge(localState: AppState, remoteDelta: DeltaEnvelope) throws -> ResponseEnvelope {
        let encoder = JSONEncoder()
        let stateData = try encoder.encode(localState)
        let deltaData = try encoder.encode(remoteDelta)
        let outData = try callABI(initialCapacity: max(64 * 1024, (stateData.count + deltaData.count) * 2)) { outPtr, outCap in
            stateData.withUnsafeBytes { sBuf in
                deltaData.withUnsafeBytes { dBuf in
                    companion_merge(
                        sBuf.bindMemory(to: UInt8.self).baseAddress,
                        stateData.count,
                        dBuf.bindMemory(to: UInt8.self).baseAddress,
                        deltaData.count,
                        outPtr,
                        outCap
                    )
                }
            }
        }
        return try JSONDecoder().decode(ResponseEnvelope.self, from: outData)
    }

    public func search(state: AppState, query: String) throws -> SearchResults {
        let stateData = try JSONEncoder().encode(state)
        let queryData = Data(query.utf8)
        let outData = try callABI(initialCapacity: max(32 * 1024, stateData.count)) { outPtr, outCap in
            stateData.withUnsafeBytes { sBuf in
                queryData.withUnsafeBytes { qBuf in
                    companion_search(
                        sBuf.bindMemory(to: UInt8.self).baseAddress,
                        stateData.count,
                        qBuf.bindMemory(to: UInt8.self).baseAddress,
                        queryData.count,
                        outPtr,
                        outCap
                    )
                }
            }
        }
        return try JSONDecoder().decode(SearchResults.self, from: outData)
    }

    public func habitStats(state: AppState, todayKey: String) throws -> [HabitStats] {
        let stateData = try JSONEncoder().encode(state)
        let dayData = Data(todayKey.utf8)
        let outData = try callABI(initialCapacity: 32 * 1024) { outPtr, outCap in
            stateData.withUnsafeBytes { sBuf in
                dayData.withUnsafeBytes { dBuf in
                    companion_habit_stats(
                        sBuf.bindMemory(to: UInt8.self).baseAddress,
                        stateData.count,
                        dBuf.bindMemory(to: UInt8.self).baseAddress,
                        dayData.count,
                        outPtr,
                        outCap
                    )
                }
            }
        }
        return try JSONDecoder().decode([HabitStats].self, from: outData)
    }

    private func callABI(
        initialCapacity: Int,
        _ invoke: (UnsafeMutablePointer<UInt8>, Int) -> Int32
    ) throws -> Data {
        _ = blood_thread_enter()
        var capacity = initialCapacity
        for _ in 0..<5 {
            var buffer = [UInt8](repeating: 0, count: capacity)
            let written = buffer.withUnsafeMutableBufferPointer { ptr -> Int32 in
                guard let base = ptr.baseAddress else { return -1 }
                return invoke(base, ptr.count)
            }
            if written >= 0 {
                return Data(buffer.prefix(Int(written)))
            } else if written == -2 {
                capacity *= 2
                continue
            } else if written == -3 {
                throw CompanionEngineError.invalidCommand("C-ABI returned -3")
            } else {
                throw CompanionEngineError.invalidInput("C-ABI returned \(written)")
            }
        }
        throw CompanionEngineError.bufferTooSmall
    }
}
#endif

// MARK: - 1:1 Pure Swift Fallback Engine (CONTRACT.md compliant)

public struct PureSwiftCompanionEngine: CompanionCoreEngine {
    public let engineName = "Swift Core Mirror"

    public init() {}

    public func version() -> Int32 { 1 }

    public func dispatch(state: AppState, command: CommandEnvelope) throws -> ResponseEnvelope {
        var next = state
        let nextClock = max(next.clock + 1, 1)
        let hlc = HLC.make(iso: command.nowIso, counter: nextClock, deviceId: command.deviceId)
        let decoder = JSONDecoder()
        let todayKey = DateKeys.dayKey(fromISO: command.nowIso)
        var deltaEntries: [DeltaEntry] = []

        switch command.type {
        case .stateSeed:
            let seeded = SeedData.initialState(
                nowIso: command.nowIso,
                deviceId: command.deviceId,
                startingClock: nextClock
            )
            next = seeded
            for f in seeded.folders { deltaEntries.append(.folder(f)) }
            for n in seeded.notes { deltaEntries.append(.note(n)) }
            for h in seeded.habits { deltaEntries.append(.habit(h)) }
            for l in seeded.habitLogs { deltaEntries.append(.habitLog(l)) }
            for tl in seeded.todoLists { deltaEntries.append(.todoList(tl)) }
            for t in seeded.todos { deltaEntries.append(.todo(t)) }

        case .folderUpsert:
            var folder = try decoder.decode(Folder.self, from: command.payload)
            folder.hlc = hlc
            folder.updatedAt = command.nowIso
            folder.deleted = false
            next.folders = upsert(folder, into: next.folders)
            next.clock = nextClock
            deltaEntries.append(.folder(folder))

        case .folderDelete:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            if var existing = next.folders.first(where: { $0.id == payload.id }) {
                existing.deleted = true
                existing.hlc = hlc
                existing.updatedAt = command.nowIso
                next.folders = upsert(existing, into: next.folders)
                deltaEntries.append(.folder(existing))
            }
            next.clock = nextClock

        case .noteUpsert:
            var note = try decoder.decode(Note.self, from: command.payload)
            note.hlc = hlc
            note.updatedAt = command.nowIso
            note.deleted = false
            note.tags = normalizeTags(note.tags)
            next.notes = upsert(note, into: next.notes)
            next.clock = nextClock
            deltaEntries.append(.note(note))

        case .noteTogglePin:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            guard var existing = next.notes.first(where: { $0.id == payload.id }) else {
                throw CompanionEngineError.invalidCommand("Note not found: \(payload.id)")
            }
            existing.pinned.toggle()
            existing.hlc = hlc
            existing.updatedAt = command.nowIso
            next.notes = upsert(existing, into: next.notes)
            next.clock = nextClock
            deltaEntries.append(.note(existing))

        case .noteDelete:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            if var existing = next.notes.first(where: { $0.id == payload.id }) {
                existing.deleted = true
                existing.hlc = hlc
                existing.updatedAt = command.nowIso
                next.notes = upsert(existing, into: next.notes)
                deltaEntries.append(.note(existing))
            }
            next.clock = nextClock

        case .habitUpsert:
            var habit = try decoder.decode(Habit.self, from: command.payload)
            habit.hlc = hlc
            habit.updatedAt = command.nowIso
            habit.deleted = false
            next.habits = upsert(habit, into: next.habits)
            next.clock = nextClock
            deltaEntries.append(.habit(habit))

        case .habitToggleLog:
            let payload = try decoder.decode(HabitToggleLogPayload.self, from: command.payload)
            let logId = "\(payload.habitId):\(payload.dayKey)"
            let updated: HabitLog
            if var existing = next.habitLogs.first(where: { $0.id == logId }) {
                if existing.deleted || existing.count <= 0 {
                    existing.deleted = false
                    existing.count = 1
                } else {
                    existing.deleted = true
                    existing.count = 0
                }
                existing.hlc = hlc
                existing.updatedAt = command.nowIso
                updated = existing
            } else {
                updated = HabitLog(
                    id: logId,
                    habitId: payload.habitId,
                    dayKey: payload.dayKey,
                    count: 1,
                    updatedAt: command.nowIso,
                    hlc: hlc,
                    deleted: false
                )
            }
            next.habitLogs = upsert(updated, into: next.habitLogs)
            next.clock = nextClock
            deltaEntries.append(.habitLog(updated))

        case .habitDelete:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            if var existing = next.habits.first(where: { $0.id == payload.id }) {
                existing.deleted = true
                existing.hlc = hlc
                existing.updatedAt = command.nowIso
                next.habits = upsert(existing, into: next.habits)
                deltaEntries.append(.habit(existing))
            }
            next.clock = nextClock

        case .todoListUpsert:
            var list = try decoder.decode(TodoList.self, from: command.payload)
            list.hlc = hlc
            list.updatedAt = command.nowIso
            list.deleted = false
            next.todoLists = upsert(list, into: next.todoLists)
            next.clock = nextClock
            deltaEntries.append(.todoList(list))

        case .todoListDelete:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            if var existing = next.todoLists.first(where: { $0.id == payload.id }) {
                existing.deleted = true
                existing.hlc = hlc
                existing.updatedAt = command.nowIso
                next.todoLists = upsert(existing, into: next.todoLists)
                deltaEntries.append(.todoList(existing))
            }
            next.clock = nextClock

        case .todoUpsert:
            var item = try decoder.decode(TodoItem.self, from: command.payload)
            item.hlc = hlc
            item.updatedAt = command.nowIso
            item.deleted = false
            next.todos = upsert(item, into: next.todos)
            next.clock = nextClock
            deltaEntries.append(.todo(item))

        case .todoToggleDone:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            guard var existing = next.todos.first(where: { $0.id == payload.id }) else {
                throw CompanionEngineError.invalidCommand("Todo not found: \(payload.id)")
            }
            existing.done.toggle()
            existing.hlc = hlc
            existing.updatedAt = command.nowIso
            next.todos = upsert(existing, into: next.todos)
            next.clock = nextClock
            deltaEntries.append(.todo(existing))

        case .todoDelete:
            let payload = try decoder.decode(IDPayload.self, from: command.payload)
            if var existing = next.todos.first(where: { $0.id == payload.id }) {
                existing.deleted = true
                existing.hlc = hlc
                existing.updatedAt = command.nowIso
                next.todos = upsert(existing, into: next.todos)
                deltaEntries.append(.todo(existing))
            }
            next.clock = nextClock
        }

        let delta = deltaEntries.isEmpty ? nil : DeltaEnvelope(hlc: hlc, entries: deltaEntries)
        let stats = try habitStats(state: next, todayKey: todayKey)
        return ResponseEnvelope(ok: true, state: next, delta: delta, habitStats: stats, error: nil)
    }

    public func merge(localState: AppState, remoteDelta: DeltaEnvelope) throws -> ResponseEnvelope {
        var next = localState
        var maxClock = max(next.clock, HLC.extractCounter(from: remoteDelta.hlc))

        for entry in remoteDelta.entries {
            maxClock = max(maxClock, HLC.extractCounter(from: entry.hlc))
            switch entry {
            case .folder(let remote):
                next.folders = mergeLWW(remote, into: next.folders)
            case .note(let remote):
                next.notes = mergeLWW(remote, into: next.notes)
            case .habit(let remote):
                next.habits = mergeLWW(remote, into: next.habits)
            case .habitLog(let remote):
                next.habitLogs = mergeLWW(remote, into: next.habitLogs)
            case .todoList(let remote):
                next.todoLists = mergeLWW(remote, into: next.todoLists)
            case .todo(let remote):
                next.todos = mergeLWW(remote, into: next.todos)
            }
        }

        next.clock = maxClock
        let todayKey = DateKeys.dayKey(fromISO: remoteDelta.hlc.split(separator: "#").first.map(String.init) ?? DateKeys.isoUTC())
        let stats = try habitStats(state: next, todayKey: todayKey)
        return ResponseEnvelope(ok: true, state: next, delta: nil, habitStats: stats, error: nil)
    }

    public func search(state: AppState, query: String) throws -> SearchResults {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else {
            return SearchResults(query: query, notes: state.activeNotes, todos: state.activeTodos)
        }

        let matchedNotes = state.activeNotes.filter { note in
            note.title.lowercased().contains(q)
                || note.bodyMd.lowercased().contains(q)
                || note.tags.contains(where: { $0.lowercased().contains(q) })
        }

        let matchedTodos = state.activeTodos.filter { todo in
            todo.text.lowercased().contains(q)
        }

        return SearchResults(query: query, notes: matchedNotes, todos: matchedTodos)
    }

    public func habitStats(state: AppState, todayKey: String) throws -> [HabitStats] {
        let last30 = DateKeys.lastNDays(endingAt: todayKey, count: 30)

        return state.habits
            .filter { !$0.deleted }
            .map { habit in
                let completedDays = Set(
                    state.habitLogs
                        .filter { !$0.deleted && $0.habitId == habit.id && $0.count > 0 }
                        .map(\.dayKey)
                )

                let completedToday = completedDays.contains(todayKey)
                let totalCompletions = completedDays.count

                let currentStreak: Int
                let bestStreak: Int
                let rate30d: Double

                switch habit.cadence {
                case .daily:
                    currentStreak = computeDailyCurrentStreak(completed: completedDays, todayKey: todayKey)
                    bestStreak = computeDailyBestStreak(completed: completedDays)
                    let hits = last30.filter { completedDays.contains($0) }.count
                    rate30d = Double(hits) / 30.0

                case .weekdays:
                    currentStreak = computeWeekdayCurrentStreak(completed: completedDays, todayKey: todayKey)
                    bestStreak = computeWeekdayBestStreak(completed: completedDays)
                    let scheduledDays = last30.filter { DateKeys.isWeekday($0) }
                    let hits = scheduledDays.filter { completedDays.contains($0) }.count
                    rate30d = scheduledDays.isEmpty ? 0.0 : Double(hits) / Double(scheduledDays.count)

                case .weekly:
                    let weeks = Set(completedDays.compactMap { DateKeys.weekKey(forDayKey: $0) })
                    currentStreak = computeWeeklyCurrentStreak(completedWeeks: weeks, todayKey: todayKey)
                    bestStreak = computeWeeklyBestStreak(completedWeeks: weeks, completedDays: completedDays)
                    let last30Weeks = Set(last30.compactMap { DateKeys.weekKey(forDayKey: $0) })
                    let hits = last30Weeks.filter { weeks.contains($0) }.count
                    rate30d = last30Weeks.isEmpty ? 0.0 : Double(hits) / Double(last30Weeks.count)
                }

                return HabitStats(
                    habitId: habit.id,
                    currentStreak: currentStreak,
                    bestStreak: bestStreak,
                    completedToday: completedToday,
                    totalCompletions: totalCompletions,
                    completionRate30d: min(1.0, max(0.0, rate30d))
                )
            }
    }

    // MARK: - LWW Helpers

    private func upsert<T: CRDTEntity>(_ entity: T, into array: [T]) -> [T] {
        var copy = array
        if let idx = copy.firstIndex(where: { $0.id == entity.id }) {
            copy[idx] = entity
        } else {
            copy.append(entity)
        }
        return copy
    }

    private func mergeLWW<T: CRDTEntity>(_ remote: T, into array: [T]) -> [T] {
        var copy = array
        if let idx = copy.firstIndex(where: { $0.id == remote.id }) {
            let local = copy[idx]
            if remote.hlc > local.hlc {
                copy[idx] = remote
            }
            // If equal HLC, keep deterministic tie-breaker (tombstone wins on exact tie).
            else if remote.hlc == local.hlc && remote.deleted && !local.deleted {
                copy[idx] = remote
            }
        } else {
            copy.append(remote)
        }
        return copy
    }

    private func normalizeTags(_ tags: [String]) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for raw in tags {
            let tag = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "#"))
                .lowercased()
            if !tag.isEmpty && seen.insert(tag).inserted {
                result.append(tag)
            }
        }
        return result
    }

    // MARK: - Streak Calculators

    private func computeDailyCurrentStreak(completed: Set<String>, todayKey: String) -> Int {
        var cursor: String?
        if completed.contains(todayKey) {
            cursor = todayKey
        } else {
            // Allow yesterday if today hasn't been checked off yet.
            cursor = DateKeys.addingDays(-1, to: todayKey)
        }
        var streak = 0
        while let day = cursor, completed.contains(day) {
            streak += 1
            cursor = DateKeys.addingDays(-1, to: day)
        }
        return streak
    }

    private func computeDailyBestStreak(completed: Set<String>) -> Int {
        let sorted = completed.sorted()
        var best = 0
        var run = 0
        var previous: String?
        for day in sorted {
            if let prev = previous, DateKeys.addingDays(1, to: prev) == day {
                run += 1
            } else {
                run = 1
            }
            best = max(best, run)
            previous = day
        }
        return best
    }

    private func computeWeekdayCurrentStreak(completed: Set<String>, todayKey: String) -> Int {
        var cursor: String? = todayKey
        // If today is a weekday and not done yet, start checking from previous day.
        if let today = cursor, DateKeys.isWeekday(today), !completed.contains(today) {
            cursor = DateKeys.addingDays(-1, to: today)
        }
        var streak = 0
        var safety = 0
        while let day = cursor, safety < 3660 {
            safety += 1
            if DateKeys.isWeekday(day) {
                if completed.contains(day) {
                    streak += 1
                } else {
                    break
                }
            }
            cursor = DateKeys.addingDays(-1, to: day)
        }
        return streak
    }

    private func computeWeekdayBestStreak(completed: Set<String>) -> Int {
        let sorted = completed.filter { DateKeys.isWeekday($0) }.sorted()
        var best = 0
        var run = 0
        var prev: String?
        for day in sorted {
            if let p = prev, isNextWeekday(after: p, equals: day) {
                run += 1
            } else {
                run = 1
            }
            best = max(best, run)
            prev = day
        }
        return best
    }

    private func isNextWeekday(after start: String, equals candidate: String) -> Bool {
        var cursor = DateKeys.addingDays(1, to: start)
        for _ in 0..<4 {
            guard let day = cursor else { return false }
            if DateKeys.isWeekday(day) {
                return day == candidate
            }
            cursor = DateKeys.addingDays(1, to: day)
        }
        return false
    }

    private func computeWeeklyCurrentStreak(completedWeeks: Set<String>, todayKey: String) -> Int {
        guard let thisWeek = DateKeys.weekKey(forDayKey: todayKey) else { return 0 }
        var dayCursor: String? = completedWeeks.contains(thisWeek) ? todayKey : DateKeys.addingDays(-7, to: todayKey)
        var streak = 0
        while let d = dayCursor, let wk = DateKeys.weekKey(forDayKey: d), completedWeeks.contains(wk) {
            streak += 1
            dayCursor = DateKeys.addingDays(-7, to: d)
        }
        return streak
    }

    private func computeWeeklyBestStreak(completedWeeks: Set<String>, completedDays: Set<String>) -> Int {
        guard !completedWeeks.isEmpty else { return 0 }
        let sortedWeeks = completedWeeks.sorted()
        return max(1, sortedWeeks.count > 0 ? longestConsecutiveWeeks(from: sortedWeeks, allDays: completedDays) : 0)
    }

    private func longestConsecutiveWeeks(from sortedWeeks: [String], allDays: Set<String>) -> Int {
        guard let minDay = allDays.min(), let maxDay = allDays.max() else { return 0 }
        var cursor: String? = minDay
        var seenWeeks = Set<String>()
        var best = 0
        var run = 0
        var safety = 0
        while let d = cursor, d <= maxDay, safety < 520 {
            safety += 1
            if let wk = DateKeys.weekKey(forDayKey: d), seenWeeks.insert(wk).inserted {
                if sortedWeeks.contains(wk) {
                    run += 1
                    best = max(best, run)
                } else {
                    run = 0
                }
            }
            cursor = DateKeys.addingDays(7, to: d)
        }
        return max(best, sortedWeeks.isEmpty ? 0 : 1)
    }
}
