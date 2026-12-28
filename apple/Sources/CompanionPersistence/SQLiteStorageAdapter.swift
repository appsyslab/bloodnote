import Foundation
import SQLite3
import CompanionCore

public enum SQLiteError: Error, LocalizedError, Sendable {
    case openFailed(String)
    case prepareFailed(String)
    case stepFailed(String)
    case execFailed(String)

    public var errorDescription: String? {
        switch self {
        case .openFailed(let m): return "SQLite open failed: \(m)"
        case .prepareFailed(let m): return "SQLite prepare failed: \(m)"
        case .stepFailed(let m): return "SQLite step failed: \(m)"
        case .execFailed(let m): return "SQLite exec failed: \(m)"
        }
    }
}

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// Native SQLite3 WAL-mode `StoragePort` adapter using Apple's built-in `SQLite3` library.
/// Implements `habits_sync.md` materialized views + append-only `operations` log + FTS5 search
/// + periodic snapshot compaction with zero external dependencies.
public actor SQLiteStorageAdapter: StoragePort {
    private nonisolated(unsafe) var db: OpaquePointer?
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    public let databasePath: String

    public init(path: String) throws {
        self.databasePath = path

        let url = URL(fileURLWithPath: path)
        let dir = url.deletingLastPathComponent()
        if path != ":memory:" && !FileManager.default.fileExists(atPath: dir.path) {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }

        var handle: OpaquePointer?
        let flags = SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX
        guard sqlite3_open_v2(path, &handle, flags, nil) == SQLITE_OK, let handle else {
            let msg = handle.map { String(cString: sqlite3_errmsg($0)) } ?? "unknown error"
            if let handle { sqlite3_close(handle) }
            throw SQLiteError.openFailed(msg)
        }
        self.db = handle

        try Self.exec(db: handle, sql: "PRAGMA journal_mode=WAL;")
        try Self.exec(db: handle, sql: "PRAGMA synchronous=NORMAL;")
        try Self.exec(db: handle, sql: "PRAGMA busy_timeout=5000;")
        try Self.migrate(db: handle)
    }

    public static func defaultApplicationSupportPath() -> String {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Bloodnote", isDirectory: true)
            .appendingPathComponent("bloodnote.sqlite3")
            .path
    }

    deinit {
        if let db {
            sqlite3_close(db)
        }
    }

    // MARK: - StoragePort

    public func loadSnapshot() async throws -> AppState? {
        let db = try requireDB()
        var stmt: OpaquePointer?
        let sql = "SELECT state_json FROM snapshots WHERE id = 1 LIMIT 1;"
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        if sqlite3_step(stmt) == SQLITE_ROW {
            guard let ptr = sqlite3_column_text(stmt, 0) else { return nil }
            let json = String(cString: ptr)
            return try decoder.decode(AppState.self, from: Data(json.utf8))
        }
        return nil
    }

    public func saveSnapshot(_ state: AppState) async throws {
        let db = try requireDB()
        let jsonData = try encoder.encode(state)
        guard let json = String(data: jsonData, encoding: .utf8) else {
            throw SQLiteError.execFailed("Failed to encode AppState as UTF-8")
        }

        try Self.exec(db: db, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            let sql = """
            INSERT INTO snapshots (id, state_json, clock, updated_at)
            VALUES (1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                state_json = excluded.state_json,
                clock = excluded.clock,
                updated_at = excluded.updated_at;
            """
            var stmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(stmt) }

            sqlite3_bind_text(stmt, 1, json, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int64(stmt, 2, Int64(bitPattern: state.clock))
            sqlite3_bind_text(stmt, 3, DateKeys.isoUTC(), -1, SQLITE_TRANSIENT)

            guard sqlite3_step(stmt) == SQLITE_DONE else {
                throw SQLiteError.stepFailed(Self.lastError(db))
            }

            try syncMaterializedViews(db: db, state: state)
            try Self.exec(db: db, sql: "COMMIT;")
        } catch {
            try? Self.exec(db: db, sql: "ROLLBACK;")
            throw error
        }
    }

    public func appendOutbox(delta: DeltaEnvelope) async throws -> Int64 {
        let db = try requireDB()
        let jsonData = try encoder.encode(delta)
        guard let json = String(data: jsonData, encoding: .utf8) else {
            throw SQLiteError.execFailed("Failed to encode DeltaEnvelope as UTF-8")
        }

        let sql = """
        INSERT INTO outbox_deltas (hlc, delta_json, synced, created_at)
        VALUES (?, ?, 0, ?);
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, delta.hlc, -1, SQLITE_TRANSIENT)
        sqlite3_bind_text(stmt, 2, json, -1, SQLITE_TRANSIENT)
        sqlite3_bind_text(stmt, 3, DateKeys.isoUTC(), -1, SQLITE_TRANSIENT)

        guard sqlite3_step(stmt) == SQLITE_DONE else {
            throw SQLiteError.stepFailed(Self.lastError(db))
        }
        let rowId = sqlite3_last_insert_rowid(db)

        // Mirror delta entries into the append-only `operations` table (habits_sync.md).
        try appendOperations(db: db, delta: delta)
        return rowId
    }

    public func pendingOutbox() async throws -> [OutboxDeltaRecord] {
        let db = try requireDB()
        let sql = "SELECT id, hlc, delta_json, synced FROM outbox_deltas WHERE synced = 0 ORDER BY id ASC;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        var records: [OutboxDeltaRecord] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            let rowId = sqlite3_column_int64(stmt, 0)
            let hlc = sqlite3_column_text(stmt, 1).map { String(cString: $0) } ?? ""
            guard let jsonPtr = sqlite3_column_text(stmt, 2) else { continue }
            let json = String(cString: jsonPtr)
            let synced = sqlite3_column_int(stmt, 3) != 0
            let delta = try decoder.decode(DeltaEnvelope.self, from: Data(json.utf8))
            records.append(OutboxDeltaRecord(rowId: rowId, hlc: hlc, delta: delta, synced: synced))
        }
        return records
    }

    public func markOutboxSynced(rowIds: [Int64]) async throws {
        guard !rowIds.isEmpty else { return }
        let db = try requireDB()
        try Self.exec(db: db, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            let selectHLC = "SELECT hlc FROM outbox_deltas WHERE id = ?;"
            var selStmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, selectHLC, -1, &selStmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(selStmt) }

            let updateOutbox = "UPDATE outbox_deltas SET synced = 1 WHERE id = ?;"
            var outStmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, updateOutbox, -1, &outStmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(outStmt) }

            let updateOps = "UPDATE operations SET is_synced = 1 WHERE hlc_timestamp = ?;"
            var opsStmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, updateOps, -1, &opsStmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(opsStmt) }

            for id in rowIds {
                sqlite3_reset(selStmt)
                sqlite3_bind_int64(selStmt, 1, id)
                var hlc: String?
                if sqlite3_step(selStmt) == SQLITE_ROW, let ptr = sqlite3_column_text(selStmt, 0) {
                    hlc = String(cString: ptr)
                }

                sqlite3_reset(outStmt)
                sqlite3_bind_int64(outStmt, 1, id)
                guard sqlite3_step(outStmt) == SQLITE_DONE else {
                    throw SQLiteError.stepFailed(Self.lastError(db))
                }

                if let hlc {
                    sqlite3_reset(opsStmt)
                    sqlite3_bind_text(opsStmt, 1, hlc, -1, SQLITE_TRANSIENT)
                    guard sqlite3_step(opsStmt) == SQLITE_DONE else {
                        throw SQLiteError.stepFailed(Self.lastError(db))
                    }
                }
            }
            try Self.exec(db: db, sql: "COMMIT;")
        } catch {
            try? Self.exec(db: db, sql: "ROLLBACK;")
            throw error
        }
    }

    public func loadCursor(for spaceId: String) async throws -> Int64 {
        let db = try requireDB()
        let sql = "SELECT last_seq FROM sync_cursors WHERE space_id = ? LIMIT 1;"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, spaceId, -1, SQLITE_TRANSIENT)
        if sqlite3_step(stmt) == SQLITE_ROW {
            return sqlite3_column_int64(stmt, 0)
        }
        return 0
    }

    public func saveCursor(_ seq: Int64, for spaceId: String) async throws {
        let db = try requireDB()
        let sql = """
        INSERT INTO sync_cursors (space_id, last_seq, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(space_id) DO UPDATE SET
            last_seq = excluded.last_seq,
            updated_at = excluded.updated_at;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, spaceId, -1, SQLITE_TRANSIENT)
        sqlite3_bind_int64(stmt, 2, seq)
        sqlite3_bind_text(stmt, 3, DateKeys.isoUTC(), -1, SQLITE_TRANSIENT)

        guard sqlite3_step(stmt) == SQLITE_DONE else {
            throw SQLiteError.stepFailed(Self.lastError(db))
        }
    }

    // MARK: - FTS5 Full-Text Search & Compaction (habits_sync.md)

    /// Instant full-text search across notes via SQLite FTS5 (`notes_fts`).
    public func searchNotesFTS(query: String) async throws -> [Note] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return (try await loadSnapshot())?.activeNotes ?? []
        }

        let matchExpr = Self.buildFTSQuery(trimmed)
        guard !matchExpr.isEmpty else { return [] }

        let db = try requireDB()
        let sql = """
        SELECT n.raw_json
        FROM notes_fts f
        JOIN notes n ON n.id = f.note_id
        WHERE notes_fts MATCH ? AND n.deleted = 0
        ORDER BY bm25(notes_fts);
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        sqlite3_bind_text(stmt, 1, matchExpr, -1, SQLITE_TRANSIENT)

        var notes: [Note] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            guard let ptr = sqlite3_column_text(stmt, 0) else { continue }
            let json = String(cString: ptr)
            if let note = try? decoder.decode(Note.self, from: Data(json.utf8)) {
                notes.append(note)
            }
        }
        return notes
    }

    public func operationCount() async throws -> Int {
        try scalarInt("SELECT COUNT(*) FROM operations;")
    }

    public func syncedOperationCount() async throws -> Int {
        try scalarInt("SELECT COUNT(*) FROM operations WHERE is_synced = 1;")
    }

    public func compactedSnapshotCount() async throws -> Int {
        try scalarInt("SELECT COUNT(*) FROM compacted_snapshots;")
    }

    /// Writes a compaction marker and prunes older acknowledged (`is_synced = 1`) operations,
    /// retaining at most `keepLatest` most recent synced rows. Returns the number of pruned ops.
    @discardableResult
    public func compactOperations(keepLatest: Int = 500) async throws -> Int {
        let db = try requireDB()
        let safeKeep = max(0, keepLatest)
        let currentClock = try scalarInt("SELECT COALESCE(clock, 0) FROM snapshots WHERE id = 1;")
        let totalOps = try scalarInt("SELECT COUNT(*) FROM operations;")

        try Self.exec(db: db, sql: "BEGIN IMMEDIATE TRANSACTION;")
        do {
            let deleteSQL = """
            DELETE FROM operations
            WHERE is_synced = 1
              AND rowid NOT IN (
                SELECT rowid FROM operations
                WHERE is_synced = 1
                ORDER BY hlc_timestamp DESC, rowid DESC
                LIMIT ?
              );
            """
            var delStmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, deleteSQL, -1, &delStmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(delStmt) }

            sqlite3_bind_int(delStmt, 1, Int32(safeKeep))
            guard sqlite3_step(delStmt) == SQLITE_DONE else {
                throw SQLiteError.stepFailed(Self.lastError(db))
            }
            let pruned = Int(sqlite3_changes(db))

            let insertMarker = """
            INSERT INTO compacted_snapshots (base_clock, op_count, pruned_count, created_at)
            VALUES (?, ?, ?, ?);
            """
            var mStmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, insertMarker, -1, &mStmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(mStmt) }

            sqlite3_bind_int64(mStmt, 1, Int64(currentClock))
            sqlite3_bind_int64(mStmt, 2, Int64(totalOps))
            sqlite3_bind_int64(mStmt, 3, Int64(pruned))
            sqlite3_bind_text(mStmt, 4, DateKeys.isoUTC(), -1, SQLITE_TRANSIENT)
            guard sqlite3_step(mStmt) == SQLITE_DONE else {
                throw SQLiteError.stepFailed(Self.lastError(db))
            }

            try Self.exec(db: db, sql: "COMMIT;")
            return pruned
        } catch {
            try? Self.exec(db: db, sql: "ROLLBACK;")
            throw error
        }
    }

    public func currentJournalMode() -> String {
        guard let db else { return "closed" }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "PRAGMA journal_mode;", -1, &stmt, nil) == SQLITE_OK else {
            return "unknown"
        }
        defer { sqlite3_finalize(stmt) }
        if sqlite3_step(stmt) == SQLITE_ROW, let ptr = sqlite3_column_text(stmt, 0) {
            return String(cString: ptr)
        }
        return "unknown"
    }

    // MARK: - Private Helpers

    private func requireDB() throws -> OpaquePointer {
        guard let db else { throw SQLiteError.openFailed("Database is closed") }
        return db
    }

    private func scalarInt(_ sql: String) throws -> Int {
        let db = try requireDB()
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }
        if sqlite3_step(stmt) == SQLITE_ROW {
            return Int(sqlite3_column_int64(stmt, 0))
        }
        return 0
    }

    private func appendOperations(db: OpaquePointer, delta: DeltaEnvelope) throws {
        let sql = """
        INSERT OR IGNORE INTO operations
            (op_id, entity_type, entity_id, hlc_timestamp, device_id, payload_blob, is_synced)
        VALUES (?, ?, ?, ?, ?, ?, 0);
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }

        for entry in delta.entries {
            let (entityType, entityId, hlc, payloadData): (String, String, String, Data)
            switch entry {
            case .folder(let f):
                (entityType, entityId, hlc, payloadData) = ("folder", f.id, f.hlc, try encoder.encode(f))
            case .note(let n):
                (entityType, entityId, hlc, payloadData) = ("note", n.id, n.hlc, try encoder.encode(n))
            case .habit(let h):
                (entityType, entityId, hlc, payloadData) = ("habit", h.id, h.hlc, try encoder.encode(h))
            case .habitLog(let l):
                (entityType, entityId, hlc, payloadData) = ("habit_log", l.id, l.hlc, try encoder.encode(l))
            case .todoList(let tl):
                (entityType, entityId, hlc, payloadData) = ("todo_list", tl.id, tl.hlc, try encoder.encode(tl))
            case .todo(let t):
                (entityType, entityId, hlc, payloadData) = ("todo", t.id, t.hlc, try encoder.encode(t))
            }

            let effectiveHLC = hlc.isEmpty ? delta.hlc : hlc
            let opId = "\(effectiveHLC):\(entityType):\(entityId)"
            let deviceId = effectiveHLC.split(separator: "#").last.map(String.init) ?? "local"
            let payloadJSON = String(data: payloadData, encoding: .utf8) ?? "{}"

            sqlite3_reset(stmt)
            sqlite3_bind_text(stmt, 1, opId, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, entityType, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 3, entityId, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 4, effectiveHLC, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 5, deviceId, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 6, payloadJSON, -1, SQLITE_TRANSIENT)

            guard sqlite3_step(stmt) == SQLITE_DONE else {
                throw SQLiteError.stepFailed(Self.lastError(db))
            }
        }
    }

    private func syncMaterializedViews(db: OpaquePointer, state: AppState) throws {
        // Clear & repopulate inside the caller's transaction so relational tables & FTS5 stay exact.
        for table in ["folders", "notes", "notes_fts", "habits", "habit_logs", "todo_lists", "todo_items"] {
            try Self.exec(db: db, sql: "DELETE FROM \(table);")
        }

        // Folders
        try bindEach(db: db, sql: "INSERT INTO folders (id, name, sort_order, hlc, deleted, raw_json) VALUES (?, ?, ?, ?, ?, ?);", items: state.folders) { stmt, f in
            sqlite3_bind_text(stmt, 1, f.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, f.name, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 3, Int32(f.sortOrder))
            sqlite3_bind_text(stmt, 4, f.hlc, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 5, f.deleted ? 1 : 0)
            sqlite3_bind_text(stmt, 6, try encodeJSONString(f), -1, SQLITE_TRANSIENT)
        }

        // Notes + FTS5
        try bindEach(db: db, sql: "INSERT INTO notes (id, folder_id, title, body_md, tags_text, pinned, hlc, deleted, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);", items: state.notes) { stmt, n in
            sqlite3_bind_text(stmt, 1, n.id, -1, SQLITE_TRANSIENT)
            if let fid = n.folderId {
                sqlite3_bind_text(stmt, 2, fid, -1, SQLITE_TRANSIENT)
            } else {
                sqlite3_bind_null(stmt, 2)
            }
            sqlite3_bind_text(stmt, 3, n.title, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 4, n.bodyMd, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 5, n.tags.joined(separator: " "), -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 6, n.pinned ? 1 : 0)
            sqlite3_bind_text(stmt, 7, n.hlc, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 8, n.deleted ? 1 : 0)
            sqlite3_bind_text(stmt, 9, try encodeJSONString(n), -1, SQLITE_TRANSIENT)
        }

        let liveNotes = state.notes.filter { !$0.deleted }
        try bindEach(db: db, sql: "INSERT INTO notes_fts (note_id, title, body_md, tags) VALUES (?, ?, ?, ?);", items: liveNotes) { stmt, n in
            sqlite3_bind_text(stmt, 1, n.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, n.title, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 3, n.bodyMd, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 4, n.tags.joined(separator: " "), -1, SQLITE_TRANSIENT)
        }

        // Habits
        try bindEach(db: db, sql: "INSERT INTO habits (id, name, cadence, archived, hlc, deleted, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?);", items: state.habits) { stmt, h in
            sqlite3_bind_text(stmt, 1, h.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, h.name, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 3, h.cadence.rawValue, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 4, h.archived ? 1 : 0)
            sqlite3_bind_text(stmt, 5, h.hlc, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 6, h.deleted ? 1 : 0)
            sqlite3_bind_text(stmt, 7, try encodeJSONString(h), -1, SQLITE_TRANSIENT)
        }

        // Habit logs
        try bindEach(db: db, sql: "INSERT INTO habit_logs (id, habit_id, day_key, count, hlc, deleted, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?);", items: state.habitLogs) { stmt, l in
            sqlite3_bind_text(stmt, 1, l.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, l.habitId, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 3, l.dayKey, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 4, Int32(l.count))
            sqlite3_bind_text(stmt, 5, l.hlc, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 6, l.deleted ? 1 : 0)
            sqlite3_bind_text(stmt, 7, try encodeJSONString(l), -1, SQLITE_TRANSIENT)
        }

        // Todo lists
        try bindEach(db: db, sql: "INSERT INTO todo_lists (id, name, sort_order, sort_key, hlc, deleted, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?);", items: state.todoLists) { stmt, tl in
            sqlite3_bind_text(stmt, 1, tl.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, tl.name, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 3, Int32(tl.sortOrder))
            if let sk = tl.sortKey {
                sqlite3_bind_text(stmt, 4, sk, -1, SQLITE_TRANSIENT)
            } else {
                sqlite3_bind_null(stmt, 4)
            }
            sqlite3_bind_text(stmt, 5, tl.hlc, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 6, tl.deleted ? 1 : 0)
            sqlite3_bind_text(stmt, 7, try encodeJSONString(tl), -1, SQLITE_TRANSIENT)
        }

        // Todo items
        try bindEach(db: db, sql: "INSERT INTO todo_items (id, list_id, text, done, priority, due_day, sort_order, sort_key, hlc, deleted, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);", items: state.todos) { stmt, t in
            sqlite3_bind_text(stmt, 1, t.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 2, t.listId, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(stmt, 3, t.text, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 4, t.done ? 1 : 0)
            sqlite3_bind_text(stmt, 5, t.priority.rawValue, -1, SQLITE_TRANSIENT)
            if let due = t.dueDay {
                sqlite3_bind_text(stmt, 6, due, -1, SQLITE_TRANSIENT)
            } else {
                sqlite3_bind_null(stmt, 6)
            }
            sqlite3_bind_int(stmt, 7, Int32(t.sortOrder))
            if let sk = t.sortKey {
                sqlite3_bind_text(stmt, 8, sk, -1, SQLITE_TRANSIENT)
            } else {
                sqlite3_bind_null(stmt, 8)
            }
            sqlite3_bind_text(stmt, 9, t.hlc, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int(stmt, 10, t.deleted ? 1 : 0)
            sqlite3_bind_text(stmt, 11, try encodeJSONString(t), -1, SQLITE_TRANSIENT)
        }
    }

    private func bindEach<T>(
        db: OpaquePointer,
        sql: String,
        items: [T],
        bind: (OpaquePointer, T) throws -> Void
    ) throws {
        guard !items.isEmpty else { return }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else {
            throw SQLiteError.prepareFailed(Self.lastError(db))
        }
        defer { sqlite3_finalize(stmt) }
        for item in items {
            sqlite3_reset(stmt)
            sqlite3_clear_bindings(stmt)
            try bind(stmt, item)
            guard sqlite3_step(stmt) == SQLITE_DONE else {
                throw SQLiteError.stepFailed(Self.lastError(db))
            }
        }
    }

    private func encodeJSONString<T: Encodable>(_ value: T) throws -> String {
        let data = try encoder.encode(value)
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    private static func buildFTSQuery(_ raw: String) -> String {
        let tokens = raw
            .split { !$0.isLetter && !$0.isNumber }
            .map { String($0) }
            .filter { !$0.isEmpty }
        return tokens.map { "\"\($0)\"*" }.joined(separator: " ")
    }

    private static func migrate(db: OpaquePointer) throws {
        let schema = """
        CREATE TABLE IF NOT EXISTS snapshots (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            state_json TEXT NOT NULL,
            clock INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS outbox_deltas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            hlc TEXT NOT NULL,
            delta_json TEXT NOT NULL,
            synced INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_outbox_synced ON outbox_deltas(synced, id);

        CREATE TABLE IF NOT EXISTS sync_cursors (
            space_id TEXT PRIMARY KEY,
            last_seq INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );

        -- Append-only operations log (habits_sync.md Section 1)
        CREATE TABLE IF NOT EXISTS operations (
            op_id TEXT PRIMARY KEY,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            hlc_timestamp TEXT NOT NULL,
            device_id TEXT NOT NULL,
            payload_blob TEXT NOT NULL,
            is_synced INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_operations_synced_hlc ON operations(is_synced, hlc_timestamp);

        -- Compaction metadata (habits_sync.md Section 4)
        CREATE TABLE IF NOT EXISTS compacted_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            base_clock INTEGER NOT NULL,
            op_count INTEGER NOT NULL,
            pruned_count INTEGER NOT NULL,
            created_at TEXT NOT NULL
        );

        -- Materialized relational views for fast reads & FTS5
        CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            hlc TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            folder_id TEXT,
            title TEXT NOT NULL,
            body_md TEXT NOT NULL,
            tags_text TEXT NOT NULL,
            pinned INTEGER NOT NULL DEFAULT 0,
            hlc TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
            note_id UNINDEXED,
            title,
            body_md,
            tags
        );

        CREATE TABLE IF NOT EXISTS habits (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            cadence TEXT NOT NULL,
            archived INTEGER NOT NULL DEFAULT 0,
            hlc TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS habit_logs (
            id TEXT PRIMARY KEY,
            habit_id TEXT NOT NULL,
            day_key TEXT NOT NULL,
            count INTEGER NOT NULL DEFAULT 1,
            hlc TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS todo_lists (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            sort_key TEXT,
            hlc TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS todo_items (
            id TEXT PRIMARY KEY,
            list_id TEXT NOT NULL,
            text TEXT NOT NULL,
            done INTEGER NOT NULL DEFAULT 0,
            priority TEXT NOT NULL,
            due_day TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0,
            sort_key TEXT,
            hlc TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );
        """
        try exec(db: db, sql: schema)
    }

    private static func exec(db: OpaquePointer, sql: String) throws {
        var errMsg: UnsafeMutablePointer<CChar>?
        let rc = sqlite3_exec(db, sql, nil, nil, &errMsg)
        if rc != SQLITE_OK {
            let msg = errMsg.map { String(cString: $0) } ?? lastError(db)
            sqlite3_free(errMsg)
            throw SQLiteError.execFailed(msg)
        }
    }

    private static func lastError(_ db: OpaquePointer) -> String {
        String(cString: sqlite3_errmsg(db))
    }
}
