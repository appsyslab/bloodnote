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
/// Zero external dependencies. Persists compacted snapshots, an append-only outbox delta table,
/// and per-space sync cursors.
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
        return sqlite3_last_insert_rowid(db)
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
            let sql = "UPDATE outbox_deltas SET synced = 1 WHERE id = ?;"
            var stmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
                throw SQLiteError.prepareFailed(Self.lastError(db))
            }
            defer { sqlite3_finalize(stmt) }

            for id in rowIds {
                sqlite3_reset(stmt)
                sqlite3_bind_int64(stmt, 1, id)
                guard sqlite3_step(stmt) == SQLITE_DONE else {
                    throw SQLiteError.stepFailed(Self.lastError(db))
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

    // MARK: - Helpers

    private func requireDB() throws -> OpaquePointer {
        guard let db else { throw SQLiteError.openFailed("Database is closed") }
        return db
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
