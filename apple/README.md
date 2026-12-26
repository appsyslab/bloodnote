# Bloodnote Apple Companion (`iOS` & `macOS`)

Native SwiftUI companion app and Swift Package implementing the Apple side of [architecture.md](../architecture.md) and [CONTRACT.md](../CONTRACT.md).

## Package Structure

- **`CompanionCore`** — Domain models (`Folder`, `Note`, `Habit`, `HabitLog`, `TodoList`, `TodoItem`, `HabitStats`), HLC/CRDT metadata, `@Observable @MainActor` `CompanionStore`, `StoragePort` / `SyncPort` protocols, and a `CompanionCoreEngine` boundary wrapping the Blood C-ABI (`companion_version`, `companion_dispatch`, `companion_merge`, `companion_search`, `companion_habit_stats`) with a 1:1 pure-Swift fallback engine (`PureSwiftCompanionEngine`).
- **`CompanionPersistence`** — Native `SQLite3` WAL-mode `StoragePort` adapter (zero external dependencies) persisting snapshots, append-only outbox deltas, and per-space sync cursors.
- **`CompanionSync`** — `CryptoKit` (`AES.GCM` 256-bit) E2EE helper + `URLSession` client matching `/sync-server` (`POST/GET /v1/spaces/:spaceId/deltas`, SSE `/v1/spaces/:spaceId/events`).
- **`BloodnoteApp`** — Multiplatform SwiftUI `NavigationSplitView` app:
  - Sidebar: Smart views (`All Notes`, `Pinned`, `Habits`, `Todos & Lists`), Folders, Tags, Engine & Sync status footer.
  - Content list: Searchable notes with pinned section, Habits summary, or Todo lists.
  - Detail view: Markdown notes editor with interactive checklist bar & formatting chips, Habits streak dashboard with 14-day heatmap & quick check-in, Todos & Lists with quick-add, priority badges, and due dates.
- **`CompanionCoreTests`** — Unit tests covering CRUD, CRDT LWW merge determinism/idempotence/tombstones, daily/weekday habit streaks, search, SQLite WAL round-trip, and CryptoKit AES-GCM round-trip.

## Build & Test (macOS)

```bash
cd apple
swift build
swift test
swift run BloodnoteApp
```

## Opening in Xcode (macOS & iOS Simulator)

1. Open `apple/Package.swift` directly in Xcode (`open apple/Package.swift`).
2. Select the `BloodnoteApp` scheme.
3. Choose **My Mac** or any **iOS 17+ Simulator** and press `⌘R`.

## Linking the Compiled Blood Core (`libcompanion_core.a`)

By default, `CompanionCore` uses `PureSwiftCompanionEngine` so builds and tests succeed out of the box.

Once `/core` builds `../core/dist/libcompanion_core.a` and `../core/dist/companion_core.h`:

1. Add a system/C target in `Package.swift` (e.g. `CCompanionCore`) with a `module.modulemap` pointing at `../core/dist/companion_core.h`:
   ```modulemap
   module CCompanionCore {
       header "../../core/dist/companion_core.h"
       link "companion_core"
       export *
   }
   ```
2. Add `CCompanionCore` to `CompanionCore`'s dependencies and pass `-DWITH_BLOOD_CORE`:
   ```bash
   swift build -Xswiftc -DWITH_BLOOD_CORE -Xlinker ../core/dist/libcompanion_core.a
   ```
3. For distribution across macOS + iOS device + iOS Simulator, bundle the slices into an `.xcframework`:
   ```bash
   xcodebuild -create-xcframework \
     -library ../core/dist/macos-arm64/libcompanion_core.a -headers ../core/dist \
     -library ../core/dist/ios-arm64/libcompanion_core.a -headers ../core/dist \
     -library ../core/dist/ios-sim-arm64/libcompanion_core.a -headers ../core/dist \
     -output CompanionCore.xcframework
   ```

The sidebar status footer automatically reflects the active engine (`Blood C-ABI v1` when linked, or `Swift Core Mirror` in fallback mode).
