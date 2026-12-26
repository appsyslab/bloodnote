# Bloodnote Shared Contract

This contract coordinates the `/core` (Blood), `/sync-server`, `/web` (React + TS + Wasm Worker), and `/apple` (SwiftUI iOS/macOS + C-ABI + SQLite) implementations of the hexagonal architecture in [architecture.md](architecture.md).

## 1. Domain Entities (JSON & CRDT LWW-Element-Set)

Every mutable entity carries LWW metadata so concurrent offline edits converge deterministically across devices:
- `id`: string (UUID or deterministic ID)
- `hlc`: string (Hybrid Logical Clock timestamp, e.g. `"2026-12-26T06:00:00Z#0001#device-a"` — lexicographically ordered)
- `updated_at`: string (ISO-8601 UTC timestamp for display)
- `deleted`: boolean (tombstone for CRDT deletion)

Entities:
- **Folder**: `{ id, name, icon, sort_order, updated_at, hlc, deleted }`
- **Note**: `{ id, folder_id: string | null, title, body_md, tags: string[], pinned: boolean, updated_at, hlc, deleted }`
- **Habit**: `{ id, name, icon, color, cadence: "daily" | "weekdays" | "weekly", target_per_period: number, archived: boolean, updated_at, hlc, deleted }`
- **HabitLog**: `{ id, habit_id, day_key: "YYYY-MM-DD", count: number, updated_at, hlc, deleted }`
- **TodoList**: `{ id, name, icon, color, sort_order, updated_at, hlc, deleted }`
- **TodoItem**: `{ id, list_id, text, done: boolean, priority: "none" | "low" | "medium" | "high", due_day: string | null, sort_order: number, updated_at, hlc, deleted }`

Derived Habit Stats (computed by Blood core):
- `{ habit_id, current_streak, best_streak, completed_today, total_completions, completion_rate_30d }`

## 2. Coarse-Grained Boundary (Blood Core Exports)

All platform bridges send JSON commands in and receive JSON responses out. No per-keystroke chatter across FFI/Wasm.

Blood `@export` C-ABI signatures (using `[u8]` / `mut [u8]` slice pairs -> `(const uint8_t*, size_t)` and `(uint8_t*, size_t)`):
- `companion_version() -> i32` (returns ABI version `1`)
- `companion_dispatch(state_in: [u8], cmd_in: [u8], out: mut [u8]) -> i32`
  - Returns bytes written into `out` (`>= 0`), or negative error code (`-1` bad input, `-2` buffer too small, `-3` invalid command).
- `companion_merge(local_state: [u8], remote_delta: [u8], out: mut [u8]) -> i32`
  - Deterministic LWW-Element-Set merge; returns bytes written into `out`.
- `companion_search(state_in: [u8], query: [u8], out: mut [u8]) -> i32`
  - Case-insensitive search across notes (title, body, tags) and todos.
- `companion_habit_stats(state_in: [u8], today_key: [u8], out: mut [u8]) -> i32`
  - Computes streaks & 30-day completion rate for all habits.

(Stateless pure buffer transforms keep the C-ABI and Wasm boundary 100% thread-safe, zero global mutable state, and trivial to persist into SQLite WAL / IndexedDB!)

### Command Envelope (`cmd_in`)
```json
{
  "type": "note.upsert",
  "now_iso": "2026-12-26T06:00:00Z",
  "device_id": "web-01",
  "payload": { ... }
}
```
Supported command `type` values:
- `folder.upsert`, `folder.delete`
- `note.upsert`, `note.toggle_pin`, `note.delete`
- `habit.upsert`, `habit.toggle_log`, `habit.delete`
- `todo_list.upsert`, `todo_list.delete`
- `todo.upsert`, `todo.toggle_done`, `todo.delete`
- `state.seed` (loads initial sample workspace)

### Response Envelope (`out`)
```json
{
  "ok": true,
  "state": { "folders": [...], "notes": [...], "habits": [...], "habit_logs": [...], "todo_lists": [...], "todos": [...], "clock": 1 },
  "delta": { "hlc": "...", "entries": [...] },
  "habit_stats": [...],
  "error": null
}
```

## 3. Sync Relay Server (`/sync-server`, default port `8787`)

Opaque encrypted delta relay — the server does NOT interpret app business logic.

- `GET /health` -> `200 OK` `{ "ok": true, "service": "bloodnote-sync", "version": "0.1.0" }`
- `POST /v1/spaces/:spaceId/deltas`
  - Body: `{ "device_id": string, "hlc": string, "ciphertext": string, "nonce": string, "version": 1 }`
  - Response `201 Created`: `{ "ok": true, "seq": number, "space_id": string, "received_at": string }`
  - Also broadcasts the stored delta over SSE to connected clients for `:spaceId`.
- `GET /v1/spaces/:spaceId/deltas?since=<seq>`
  - Response `200 OK`: `{ "ok": true, "space_id": string, "latest_seq": number, "deltas": [ ... ] }`
- `GET /v1/spaces/:spaceId/events?since=<seq>`
  - `text/event-stream` emitting `event: delta\nid: <seq>\ndata: <json>\n\n` (with keepalive comments).
- CORS enabled for local web dev (`Access-Control-Allow-Origin: *`).
