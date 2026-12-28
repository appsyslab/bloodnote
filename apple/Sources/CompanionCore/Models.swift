import Foundation

// MARK: - CRDT Metadata

public protocol CRDTEntity: Identifiable, Codable, Sendable, Equatable {
    var id: String { get }
    var hlc: String { get set }
    var updatedAt: String { get set }
    var deleted: Bool { get set }
}

public enum HLC {
    /// Produces a lexicographically ordered Hybrid Logical Clock string matching CONTRACT.md:
    /// `"2026-12-26T06:00:00Z#0001#device-a"`
    public static func make(iso: String, counter: UInt64, deviceId: String) -> String {
        let padded = String(format: "%04llu", counter)
        let safeDevice = deviceId.isEmpty ? "apple-local" : deviceId
        return "\(iso)#\(padded)#\(safeDevice)"
    }

    public static func extractCounter(from hlc: String) -> UInt64 {
        let parts = hlc.split(separator: "#")
        guard parts.count >= 2, let counter = UInt64(parts[1]) else {
            return 0
        }
        return counter
    }
}

public enum DateKeys {
    private static func makeDayFormatter() -> ISO8601DateFormatter {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withFullDate]
        f.timeZone = TimeZone(secondsFromGMT: 0)
        return f
    }

    public static func todayUTC(from date: Date = Date()) -> String {
        makeDayFormatter().string(from: date)
    }

    public static func isoUTC(from date: Date = Date()) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = TimeZone(secondsFromGMT: 0)
        return f.string(from: date)
    }

    public static func dayKey(fromISO iso: String) -> String {
        if iso.count >= 10 {
            return String(iso.prefix(10))
        }
        return todayUTC()
    }

    public static func date(fromDayKey key: String) -> Date? {
        let parts = key.split(separator: "-")
        guard parts.count == 3,
              let year = Int(parts[0]),
              let month = Int(parts[1]),
              let day = Int(parts[2]) else {
            return nil
        }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal.date(from: DateComponents(year: year, month: month, day: day))
    }

    public static func addingDays(_ days: Int, to key: String) -> String? {
        guard let date = date(fromDayKey: key) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        guard let shifted = cal.date(byAdding: .day, value: days, to: date) else { return nil }
        return makeDayFormatter().string(from: shifted)
    }

    /// Returns 1 = Sunday ... 7 = Saturday in UTC Gregorian calendar.
    public static func weekday(forDayKey key: String) -> Int? {
        guard let date = date(fromDayKey: key) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal.component(.weekday, from: date)
    }

    public static func isWeekday(_ key: String) -> Bool {
        guard let wd = weekday(forDayKey: key) else { return false }
        return wd >= 2 && wd <= 6
    }

    /// Returns ISO week identifier e.g. "2026-W52".
    public static func weekKey(forDayKey key: String) -> String? {
        guard let date = date(fromDayKey: key) else { return nil }
        var cal = Calendar(identifier: .iso8601)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        let year = cal.component(.yearForWeekOfYear, from: date)
        let week = cal.component(.weekOfYear, from: date)
        return String(format: "%04d-W%02d", year, week)
    }

    public static func lastNDays(endingAt todayKey: String, count: Int) -> [String] {
        guard count > 0 else { return [] }
        var keys: [String] = []
        keys.reserveCapacity(count)
        for offset in stride(from: -(count - 1), through: 0, by: 1) {
            if let k = addingDays(offset, to: todayKey) {
                keys.append(k)
            }
        }
        return keys
    }
}

// MARK: - Domain Entities (matching CONTRACT.md JSON keys)

public struct Folder: CRDTEntity {
    public var id: String
    public var name: String
    public var icon: String
    public var sortOrder: Int
    public var updatedAt: String
    public var hlc: String
    public var deleted: Bool

    enum CodingKeys: String, CodingKey {
        case id, name, icon
        case sortOrder = "sort_order"
        case updatedAt = "updated_at"
        case hlc, deleted
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        icon: String = "folder",
        sortOrder: Int = 0,
        updatedAt: String = DateKeys.isoUTC(),
        hlc: String = "",
        deleted: Bool = false
    ) {
        self.id = id
        self.name = name
        self.icon = icon
        self.sortOrder = sortOrder
        self.updatedAt = updatedAt
        self.hlc = hlc
        self.deleted = deleted
    }
}

public struct Note: CRDTEntity {
    public var id: String
    public var folderId: String?
    public var title: String
    public var bodyMd: String
    public var tags: [String]
    public var pinned: Bool
    public var updatedAt: String
    public var hlc: String
    public var deleted: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case folderId = "folder_id"
        case title
        case bodyMd = "body_md"
        case tags, pinned
        case updatedAt = "updated_at"
        case hlc, deleted
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        folderId: String? = nil,
        title: String = "",
        bodyMd: String = "",
        tags: [String] = [],
        pinned: Bool = false,
        updatedAt: String = DateKeys.isoUTC(),
        hlc: String = "",
        deleted: Bool = false
    ) {
        self.id = id
        self.folderId = folderId
        self.title = title
        self.bodyMd = bodyMd
        self.tags = tags
        self.pinned = pinned
        self.updatedAt = updatedAt
        self.hlc = hlc
        self.deleted = deleted
    }

    public var previewLine: String {
        let lines = bodyMd
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        return lines.first?
            .replacingOccurrences(of: "- [x] ", with: "☑ ")
            .replacingOccurrences(of: "- [ ] ", with: "☐ ")
            .replacingOccurrences(of: "# ", with: "")
            .replacingOccurrences(of: "## ", with: "")
            ?? "No additional text"
    }

    public var checklistProgress: (completed: Int, total: Int) {
        var completed = 0
        var total = 0
        for line in bodyMd.split(separator: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("- [x] ") || trimmed.hasPrefix("- [X] ") {
                total += 1
                completed += 1
            } else if trimmed.hasPrefix("- [ ] ") {
                total += 1
            }
        }
        return (completed, total)
    }

    public var wordCount: Int {
        bodyMd.split { $0.isWhitespace || $0.isNewline }.count
    }
}

public enum HabitCadence: String, Codable, CaseIterable, Sendable, Identifiable {
    case daily
    case weekdays
    case weekly

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .daily: return "Daily"
        case .weekdays: return "Weekdays"
        case .weekly: return "Weekly"
        }
    }
}

public struct Habit: CRDTEntity {
    public var id: String
    public var name: String
    public var icon: String
    public var color: String
    public var cadence: HabitCadence
    public var targetPerPeriod: Int
    public var archived: Bool
    public var updatedAt: String
    public var hlc: String
    public var deleted: Bool

    enum CodingKeys: String, CodingKey {
        case id, name, icon, color, cadence
        case targetPerPeriod = "target_per_period"
        case archived
        case updatedAt = "updated_at"
        case hlc, deleted
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        icon: String = "flame.fill",
        color: String = "orange",
        cadence: HabitCadence = .daily,
        targetPerPeriod: Int = 1,
        archived: Bool = false,
        updatedAt: String = DateKeys.isoUTC(),
        hlc: String = "",
        deleted: Bool = false
    ) {
        self.id = id
        self.name = name
        self.icon = icon
        self.color = color
        self.cadence = cadence
        self.targetPerPeriod = max(1, targetPerPeriod)
        self.archived = archived
        self.updatedAt = updatedAt
        self.hlc = hlc
        self.deleted = deleted
    }
}

public struct HabitLog: CRDTEntity {
    public var id: String
    public var habitId: String
    public var dayKey: String
    public var count: Int
    public var updatedAt: String
    public var hlc: String
    public var deleted: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case habitId = "habit_id"
        case dayKey = "day_key"
        case count
        case updatedAt = "updated_at"
        case hlc, deleted
    }

    public init(
        id: String? = nil,
        habitId: String,
        dayKey: String,
        count: Int = 1,
        updatedAt: String = DateKeys.isoUTC(),
        hlc: String = "",
        deleted: Bool = false
    ) {
        self.id = id ?? "\(habitId):\(dayKey)"
        self.habitId = habitId
        self.dayKey = dayKey
        self.count = count
        self.updatedAt = updatedAt
        self.hlc = hlc
        self.deleted = deleted
    }
}

public struct TodoList: CRDTEntity {
    public var id: String
    public var name: String
    public var icon: String
    public var color: String
    public var sortOrder: Int
    public var sortKey: String?
    public var updatedAt: String
    public var hlc: String
    public var deleted: Bool

    enum CodingKeys: String, CodingKey {
        case id, name, icon, color
        case sortOrder = "sort_order"
        case sortKey = "sort_key"
        case updatedAt = "updated_at"
        case hlc, deleted
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        name: String,
        icon: String = "checklist",
        color: String = "blue",
        sortOrder: Int = 0,
        sortKey: String? = nil,
        updatedAt: String = DateKeys.isoUTC(),
        hlc: String = "",
        deleted: Bool = false
    ) {
        self.id = id
        self.name = name
        self.icon = icon
        self.color = color
        self.sortOrder = sortOrder
        self.sortKey = sortKey
        self.updatedAt = updatedAt
        self.hlc = hlc
        self.deleted = deleted
    }
}

public enum TodoPriority: String, Codable, CaseIterable, Sendable, Identifiable {
    case none
    case low
    case medium
    case high

    public var id: String { rawValue }

    public var sortRank: Int {
        switch self {
        case .high: return 3
        case .medium: return 2
        case .low: return 1
        case .none: return 0
        }
    }

    public var label: String {
        switch self {
        case .none: return "None"
        case .low: return "Low"
        case .medium: return "Medium"
        case .high: return "High"
        }
    }
}

public struct TodoItem: CRDTEntity {
    public var id: String
    public var listId: String
    public var text: String
    public var done: Bool
    public var priority: TodoPriority
    public var dueDay: String?
    public var sortOrder: Int
    public var sortKey: String?
    public var updatedAt: String
    public var hlc: String
    public var deleted: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case listId = "list_id"
        case text, done, priority
        case dueDay = "due_day"
        case sortOrder = "sort_order"
        case sortKey = "sort_key"
        case updatedAt = "updated_at"
        case hlc, deleted
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        listId: String,
        text: String,
        done: Bool = false,
        priority: TodoPriority = .none,
        dueDay: String? = nil,
        sortOrder: Int = 0,
        sortKey: String? = nil,
        updatedAt: String = DateKeys.isoUTC(),
        hlc: String = "",
        deleted: Bool = false
    ) {
        self.id = id
        self.listId = listId
        self.text = text
        self.done = done
        self.priority = priority
        self.dueDay = dueDay
        self.sortOrder = sortOrder
        self.sortKey = sortKey
        self.updatedAt = updatedAt
        self.hlc = hlc
        self.deleted = deleted
    }
}

// MARK: - Derived Stats & Search

public struct HabitStats: Codable, Sendable, Equatable, Identifiable {
    public var id: String { habitId }
    public var habitId: String
    public var currentStreak: Int
    public var bestStreak: Int
    public var completedToday: Bool
    public var totalCompletions: Int
    public var completionRate30d: Double

    enum CodingKeys: String, CodingKey {
        case habitId = "habit_id"
        case currentStreak = "current_streak"
        case bestStreak = "best_streak"
        case completedToday = "completed_today"
        case totalCompletions = "total_completions"
        case completionRate30d = "completion_rate_30d"
    }

    public init(
        habitId: String,
        currentStreak: Int,
        bestStreak: Int,
        completedToday: Bool,
        totalCompletions: Int,
        completionRate30d: Double
    ) {
        self.habitId = habitId
        self.currentStreak = currentStreak
        self.bestStreak = bestStreak
        self.completedToday = completedToday
        self.totalCompletions = totalCompletions
        self.completionRate30d = completionRate30d
    }
}

public struct SearchResults: Codable, Sendable, Equatable {
    public var query: String
    public var notes: [Note]
    public var todos: [TodoItem]

    public init(query: String, notes: [Note] = [], todos: [TodoItem] = []) {
        self.query = query
        self.notes = notes
        self.todos = todos
    }
}

// MARK: - App State Snapshot

public struct AppState: Codable, Sendable, Equatable {
    public var folders: [Folder]
    public var notes: [Note]
    public var habits: [Habit]
    public var habitLogs: [HabitLog]
    public var todoLists: [TodoList]
    public var todos: [TodoItem]
    public var clock: UInt64

    enum CodingKeys: String, CodingKey {
        case folders, notes, habits
        case habitLogs = "habit_logs"
        case todoLists = "todo_lists"
        case todos, clock
    }

    public init(
        folders: [Folder] = [],
        notes: [Note] = [],
        habits: [Habit] = [],
        habitLogs: [HabitLog] = [],
        todoLists: [TodoList] = [],
        todos: [TodoItem] = [],
        clock: UInt64 = 0
    ) {
        self.folders = folders
        self.notes = notes
        self.habits = habits
        self.habitLogs = habitLogs
        self.todoLists = todoLists
        self.todos = todos
        self.clock = clock
    }

    // Convenience active (non-tombstoned) accessors
    public var activeFolders: [Folder] {
        folders.filter { !$0.deleted }.sorted { $0.sortOrder < $1.sortOrder }
    }

    public var activeNotes: [Note] {
        notes.filter { !$0.deleted }.sorted {
            if $0.pinned != $1.pinned { return $0.pinned && !$1.pinned }
            return $0.updatedAt > $1.updatedAt
        }
    }

    public var activeHabits: [Habit] {
        habits.filter { !$0.deleted && !$0.archived }.sorted { $0.name < $1.name }
    }

    public var activeTodoLists: [TodoList] {
        todoLists.filter { !$0.deleted }.sorted {
            if let lk = $0.sortKey, !lk.isEmpty, let rk = $1.sortKey, !rk.isEmpty, lk != rk {
                return lk < rk
            }
            return $0.sortOrder < $1.sortOrder
        }
    }

    public var activeTodos: [TodoItem] {
        todos.filter { !$0.deleted }.sorted {
            if $0.done != $1.done { return !$0.done && $1.done }
            if let lk = $0.sortKey, !lk.isEmpty, let rk = $1.sortKey, !rk.isEmpty, lk != rk {
                return lk < rk
            }
            if $0.sortOrder != $1.sortOrder { return $0.sortOrder < $1.sortOrder }
            return $0.updatedAt > $1.updatedAt
        }
    }

    public var allTags: [String] {
        var set = Set<String>()
        for note in notes where !note.deleted {
            for tag in note.tags {
                let normalized = tag.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if !normalized.isEmpty {
                    set.insert(normalized)
                }
            }
        }
        return set.sorted()
    }
}

// MARK: - Delta & Command/Response Envelopes

public enum DeltaEntry: Codable, Sendable, Equatable {
    case folder(Folder)
    case note(Note)
    case habit(Habit)
    case habitLog(HabitLog)
    case todoList(TodoList)
    case todo(TodoItem)

    private enum CodingKeys: String, CodingKey {
        case kind, entity
    }

    private enum Kind: String, Codable {
        case folder, note, habit
        case habitLog = "habit_log"
        case todoList = "todo_list"
        case todo
    }

    public var hlc: String {
        switch self {
        case .folder(let v): return v.hlc
        case .note(let v): return v.hlc
        case .habit(let v): return v.hlc
        case .habitLog(let v): return v.hlc
        case .todoList(let v): return v.hlc
        case .todo(let v): return v.hlc
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(Kind.self, forKey: .kind)
        switch kind {
        case .folder:
            self = .folder(try container.decode(Folder.self, forKey: .entity))
        case .note:
            self = .note(try container.decode(Note.self, forKey: .entity))
        case .habit:
            self = .habit(try container.decode(Habit.self, forKey: .entity))
        case .habitLog:
            self = .habitLog(try container.decode(HabitLog.self, forKey: .entity))
        case .todoList:
            self = .todoList(try container.decode(TodoList.self, forKey: .entity))
        case .todo:
            self = .todo(try container.decode(TodoItem.self, forKey: .entity))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .folder(let v):
            try container.encode(Kind.folder, forKey: .kind)
            try container.encode(v, forKey: .entity)
        case .note(let v):
            try container.encode(Kind.note, forKey: .kind)
            try container.encode(v, forKey: .entity)
        case .habit(let v):
            try container.encode(Kind.habit, forKey: .kind)
            try container.encode(v, forKey: .entity)
        case .habitLog(let v):
            try container.encode(Kind.habitLog, forKey: .kind)
            try container.encode(v, forKey: .entity)
        case .todoList(let v):
            try container.encode(Kind.todoList, forKey: .kind)
            try container.encode(v, forKey: .entity)
        case .todo(let v):
            try container.encode(Kind.todo, forKey: .kind)
            try container.encode(v, forKey: .entity)
        }
    }
}

public struct DeltaEnvelope: Codable, Sendable, Equatable {
    public var hlc: String
    public var entries: [DeltaEntry]

    public init(hlc: String, entries: [DeltaEntry]) {
        self.hlc = hlc
        self.entries = entries
    }
}

public enum CommandType: String, Codable, Sendable {
    case folderUpsert = "folder.upsert"
    case folderDelete = "folder.delete"
    case noteUpsert = "note.upsert"
    case noteTogglePin = "note.toggle_pin"
    case noteDelete = "note.delete"
    case habitUpsert = "habit.upsert"
    case habitToggleLog = "habit.toggle_log"
    case habitDelete = "habit.delete"
    case todoListUpsert = "todo_list.upsert"
    case todoListDelete = "todo_list.delete"
    case todoUpsert = "todo.upsert"
    case todoToggleDone = "todo.toggle_done"
    case todoDelete = "todo.delete"
    case stateSeed = "state.seed"
}

public struct CommandEnvelope: Codable, Sendable {
    public var type: CommandType
    public var nowIso: String
    public var deviceId: String
    public var payload: Data

    enum CodingKeys: String, CodingKey {
        case type
        case nowIso = "now_iso"
        case deviceId = "device_id"
        case payload
    }

    public init(
        type: CommandType,
        nowIso: String = DateKeys.isoUTC(),
        deviceId: String = "apple-local",
        payload: Data = Data("{}".utf8)
    ) {
        self.type = type
        self.nowIso = nowIso
        self.deviceId = deviceId
        self.payload = payload
    }

    public init<T: Encodable>(
        type: CommandType,
        nowIso: String = DateKeys.isoUTC(),
        deviceId: String = "apple-local",
        value: T
    ) throws {
        self.type = type
        self.nowIso = nowIso
        self.deviceId = deviceId
        self.payload = try JSONEncoder().encode(value)
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.type = try container.decode(CommandType.self, forKey: .type)
        self.nowIso = try container.decode(String.self, forKey: .nowIso)
        self.deviceId = try container.decode(String.self, forKey: .deviceId)
        let raw = try container.decode(AnyJSONValue.self, forKey: .payload)
        self.payload = try JSONEncoder().encode(raw)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(type, forKey: .type)
        try container.encode(nowIso, forKey: .nowIso)
        try container.encode(deviceId, forKey: .deviceId)
        let raw = (try? JSONDecoder().decode(AnyJSONValue.self, from: payload)) ?? .object([:])
        try container.encode(raw, forKey: .payload)
    }
}

public struct ResponseEnvelope: Codable, Sendable {
    public var ok: Bool
    public var state: AppState
    public var delta: DeltaEnvelope?
    public var habitStats: [HabitStats]
    public var error: String?

    enum CodingKeys: String, CodingKey {
        case ok, state, delta
        case habitStats = "habit_stats"
        case error
    }

    public init(
        ok: Bool,
        state: AppState,
        delta: DeltaEnvelope? = nil,
        habitStats: [HabitStats] = [],
        error: String? = nil
    ) {
        self.ok = ok
        self.state = state
        self.delta = delta
        self.habitStats = habitStats
        self.error = error
    }
}

// MARK: - Helper Payloads

public struct IDPayload: Codable, Sendable {
    public var id: String
    public init(id: String) { self.id = id }
}

public struct HabitToggleLogPayload: Codable, Sendable {
    public var habitId: String
    public var dayKey: String

    enum CodingKeys: String, CodingKey {
        case habitId = "habit_id"
        case dayKey = "day_key"
    }

    public init(habitId: String, dayKey: String) {
        self.habitId = habitId
        self.dayKey = dayKey
    }
}

public struct EmptyPayload: Codable, Sendable {
    public init() {}
}

// MARK: - Generic JSON Value for CommandEnvelope serialization

public enum AnyJSONValue: Codable, Sendable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([AnyJSONValue])
    case object([String: AnyJSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let a = try? container.decode([AnyJSONValue].self) {
            self = .array(a)
        } else if let o = try? container.decode([String: AnyJSONValue].self) {
            self = .object(o)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let b): try container.encode(b)
        case .number(let n): try container.encode(n)
        case .string(let s): try container.encode(s)
        case .array(let a): try container.encode(a)
        case .object(let o): try container.encode(o)
        }
    }
}
