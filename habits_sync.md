For an Option 1 (Shared Blood Core) architecture, you shouldn't treat notes, habits, and lists as the same kind of data—each has a different conflict profile. Storing them in a unified local SQLite schema via an append-only operation log (event/delta table) while letting Blood run specialized per-entity merge rules gives you Apple Notes-level responsiveness and reliable offline sync.

1. Data Storage (The Local SQLite Schema)
Store everything locally via the host's SQLite adapter (C SQLite on iOS/macOS, OPFS/IndexedDB on Web) using a materialized view + delta log pattern:

operations (Source of Truth for Sync): An append-only table storing every local and remote mutation (op_id, entity_type, entity_id, hlc_timestamp, device_id, payload_blob, is_synced).

notes, habits, habit_logs, lists, list_items (Materialized Views): Fast, indexed relational tables optimized for instant UI reads, full-text search (FTS5), and native SwiftUI queries. Whenever Blood processes an operation (local or remote), it emits a transaction to update both operations and the corresponding view table.

2. Per-Entity Merge Strategy (Inside the Blood Core)
Instead of a heavy, one-size-fits-all CRDT, use the simplest deterministic conflict-free structure for each data type:

Habits & Habit Logs (Append-Only Event Set): Never store current_streak as a mutable integer that gets overwritten. Store immutable check-in events (habit_id, local_date, completed_at, device_id). Merging two devices is just a set union, and the Blood core deterministically computes streaks and completion rates from the log.

Todos & Lists (LWW-Element-Set + Fractional Indexing):

Fields (title, is_completed, due_date): Use Last-Write-Wins (LWW) keyed by a Hybrid Logical Clock (HLC)—never raw wall-clock time, so a skewed phone clock can't overwrite newer edits.

Ordering: Store a fractional index string (e.g., "a0", "a1", "a0V") on each item so drag-and-drop reordering updates a single row without rewriting the whole list.

Notes (Block-Tree or Sequence CRDT): Break Apple Notes-style documents into ordered blocks (paragraphs, headings, checklists, attachments). Use a sequence CRDT (like Yjs/RGA-style logic) for inline text editing within a block so concurrent edits on Mac and iPhone merge cleanly without overwriting a whole paragraph.

3. Sync Protocol (Offline-First Delta Relay)
Keep the sync layer completely decoupled from the domain logic using Blood's SyncTransportPort:

Optimistic Local Write: User toggles a habit or types in a note → Blood validates and creates an HLC-stamped operation → Host commits it to SQLite (operations + view table) in WAL mode. UI updates instantly.

Push (Background Batch): The host batches rows where is_synced = 0, encrypts the payload_blob at the platform edge (CryptoKit / Web Crypto), and pushes them to the sync relay.

Pull (Cursor-Based): Clients pull new remote operations since their last known server_cursor via WebSocket/SSE (live updates) or HTTP (on app wake).

Apply & Converge: Remote operations are fed into the Blood core, which deduplicates by op_id, applies the deterministic merge rules, and emits materialized view diffs back to SQLite and SwiftUI/React.

4. Periodic Compaction (Snapshots)
To keep storage and new-device sync times small as the operations table grows, have the Blood core periodically emit a compacted snapshot (e.g., every ~500–1,000 operations for a note) and prune older acknowledged deltas. A brand-new device downloads the latest snapshot plus only the deltas created after it.
