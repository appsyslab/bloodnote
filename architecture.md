For **Option 1 (Shared Blood Core)**, the cleanest high-SLA architecture is a **Hexagonal (Ports & Adapters) core** where Blood owns all domain logic, state machines, and conflict resolution, while SwiftUI and the Web frontend act as thin, native presentation and persistence shells.

### 1. The Blood Core (The Single Source of Truth)

Keep this layer pure, deterministic, and completely independent of UI frameworks.

* **Domain Models & State Machines:** Habit definitions, streak calculations, recurrence rules, todo lists, and Apple Notes-style block/document trees.
* **CRDT / Merge Engine:** Deterministic conflict resolution for offline edits across devices (e.g., LWW-Element-Set for todos/habits, and a sequence/tree CRDT for rich-text notes).
* **Typed Effects (Ports):** Declare side effects explicitly as Blood effect interfaces—`Clock`, `StoragePort`, `SyncTransportPort`, and `UUIDGenerator`—rather than calling OS APIs directly inside the domain logic.
* **Verification Suite:** Because side effects are mocked via Blood's effect handlers, run property-based tests and `verify` model checks against your sync engine and streak-calculation edge cases (timezone shifts, DST transitions, concurrent offline edits) directly in CI.

### 2. The Platform Bridges (FFI & Wasm)

Keep the boundary coarse-grained to avoid serialization overhead. Instead of chatting across the bridge on every keystroke, send **commands** in and receive **state snapshots/diffs** out.

* **Apple (iOS & macOS):** Compile the Blood core as a native static/dynamic library (`libcompanion_core.a`/`.xcframework`) exposing a minimal C-ABI surface. Wrap it in a thin Swift Package (`CompanionCore`) that exposes an `actor` or `@Observable` state container to SwiftUI, keeping all C-pointer management out of your views.
* **Web:** Compile the same Blood core to WebAssembly (`companion_core.wasm`) and run it inside a **Web Worker** so CRDT merges and parsing never block the main UI thread.

### 3. Native Storage & Security (Where You Protect the SLA)

To avoid pre-alpha storage/crypto risks while keeping offline-first speed:

* **Local Persistence:** Implement `StoragePort` on the host side using battle-tested **C SQLite** (on iOS/macOS via GRDB or native SQLite) and **IndexedDB / OPFS-backed SQLite** on the Web. The Blood core emits structured write operations/deltas; the host commits them transactionally in WAL mode.
* **Transport & Auth (Edge):** Terminate TLS, OAuth/Passkeys, and end-to-end encryption using OS/platform primitives (`URLSession` + CryptoKit on Apple, Web Crypto API in the browser) *before* payloads hit Blood.

### 4. Sync Server

* A lightweight sync relay (can be Blood behind a TLS-terminating reverse proxy like Caddy/Cloudflare, or a simple Go/serverless relay) that stores opaque encrypted CRDT deltas and fans them out via WebSockets/SSE. It doesn't even need to understand your app's business logic because the Blood core on every client already guarantees convergence.

### Suggested Repo Layout

```text
/core             # Pure Blood workspace (domain, CRDTs, typed effects, verify tests)
  /bindings       # C-ABI exports (for Apple) & Wasm exports (for Web)
/apple            # Xcode workspace (SwiftUI iOS + macOS, SQLite adapter, CryptoKit)
/web              # React/TypeScript frontend (Web Worker hosting .wasm, IndexedDB/OPFS)
/sync-server      # Thin relay for encrypted deltas behind TLS proxy

```

This setup lets you showcase Blood's strongest differentiators (tiny Wasm footprint, typed effects, formal state-machine verification, zero-GC native performance) right at the heart of the app, while relying on Apple and browser standards for UI polish, durable SQLite storage, and production security.
