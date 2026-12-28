import XCTest
@testable import CompanionCore
@testable import CompanionPersistence

final class SQLitePersistenceTests: XCTestCase {
    func testSQLiteWALSnapshotOutboxAndCursorRoundTrip() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("bloodnote-test-\(UUID().uuidString)", isDirectory: true)
        let dbPath = tempDir.appendingPathComponent("test.sqlite3").path
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let adapter = try SQLiteStorageAdapter(path: dbPath)
        let mode = await adapter.currentJournalMode()
        XCTAssertEqual(mode.lowercased(), "wal")

        let initial = try await adapter.loadSnapshot()
        XCTAssertNil(initial)

        let state = SeedData.initialState(nowIso: "2026-12-26T06:00:00Z", deviceId: "mac-test")
        try await adapter.saveSnapshot(state)
        let loaded = try await adapter.loadSnapshot()
        XCTAssertEqual(loaded, state)

        let note = Note(id: "n-outbox", title: "Outbox Test", bodyMd: "Hello WAL", hlc: "2026-12-26T06:10:00Z#0099#mac-test")
        let delta = DeltaEnvelope(hlc: note.hlc, entries: [.note(note)])
        let rowId = try await adapter.appendOutbox(delta: delta)
        XCTAssertGreaterThan(rowId, 0)

        let pending = try await adapter.pendingOutbox()
        XCTAssertEqual(pending.count, 1)
        XCTAssertEqual(pending[0].hlc, note.hlc)
        XCTAssertEqual(pending[0].delta, delta)

        try await adapter.markOutboxSynced(rowIds: [rowId])
        let pendingAfter = try await adapter.pendingOutbox()
        XCTAssertTrue(pendingAfter.isEmpty)

        try await adapter.saveCursor(42, for: "space-a")
        let cursor = try await adapter.loadCursor(for: "space-a")
        XCTAssertEqual(cursor, 42)
        let unknownCursor = try await adapter.loadCursor(for: "space-b")
        XCTAssertEqual(unknownCursor, 0)
    }

    func testFTS5SearchAndOperationsLogAndCompaction() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("bloodnote-fts-\(UUID().uuidString)", isDirectory: true)
        let dbPath = tempDir.appendingPathComponent("fts.sqlite3").path
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let adapter = try SQLiteStorageAdapter(path: dbPath)
        let liveNote = Note(
            id: "n-live",
            title: "Hexagonal Architecture",
            bodyMd: "Deterministic CRDT convergence with SQLite FTS5.",
            tags: ["blood", "sync"],
            hlc: "2026-12-26T06:00:00Z#0001#mac"
        )
        let deletedNote = Note(
            id: "n-dead",
            title: "Deleted Hexagonal Draft",
            bodyMd: "Should not appear in FTS5 search.",
            tags: ["blood"],
            hlc: "2026-12-26T06:00:00Z#0002#mac",
            deleted: true
        )
        try await adapter.saveSnapshot(AppState(notes: [liveNote, deletedNote], clock: 2))

        // FTS5 matches title, body, tags, handles punctuation safely, and excludes tombstones.
        let byTitle = try await adapter.searchNotesFTS(query: "Hexagon")
        XCTAssertEqual(byTitle.map(\.id), ["n-live"])

        let byBody = try await adapter.searchNotesFTS(query: "FTS5.")
        XCTAssertEqual(byBody.map(\.id), ["n-live"])

        let byTag = try await adapter.searchNotesFTS(query: "sync")
        XCTAssertEqual(byTag.map(\.id), ["n-live"])

        let noMatch = try await adapter.searchNotesFTS(query: "nonexistent-term")
        XCTAssertTrue(noMatch.isEmpty)

        // Append 5 deltas into outbox (mirrored into `operations`).
        var rowIds: [Int64] = []
        for i in 1...5 {
            let hlc = String(format: "2026-12-26T06:%02d:00Z#%04d#mac", i, i)
            let note = Note(id: "n-\(i)", title: "Op \(i)", bodyMd: "Body \(i)", hlc: hlc)
            let delta = DeltaEnvelope(hlc: hlc, entries: [.note(note)])
            rowIds.append(try await adapter.appendOutbox(delta: delta))
        }
        let opCountBefore = try await adapter.operationCount()
        XCTAssertEqual(opCountBefore, 5)

        // Mark first 4 synced, leave 5th unsynced.
        try await adapter.markOutboxSynced(rowIds: Array(rowIds.prefix(4)))
        let syncedCount = try await adapter.syncedOperationCount()
        XCTAssertEqual(syncedCount, 4)

        // Compact keeping latest 1 synced op -> prunes 3 older synced ops, retains 1 synced + 1 unsynced = 2 ops.
        let pruned = try await adapter.compactOperations(keepLatest: 1)
        XCTAssertEqual(pruned, 3)

        let opCountAfter = try await adapter.operationCount()
        XCTAssertEqual(opCountAfter, 2)

        let snapshotMarkers = try await adapter.compactedSnapshotCount()
        XCTAssertEqual(snapshotMarkers, 1)
    }
}
