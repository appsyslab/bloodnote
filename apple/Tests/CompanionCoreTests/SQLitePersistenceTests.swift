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
}
