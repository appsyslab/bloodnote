# Bloodnote Core (`companion_core`)

Pure, deterministic Hexagonal (Ports & Adapters) domain core written in **Blood v0.0.23**.
Zero OS dependencies — compiles to native static libraries for Apple (macOS & iOS) and WebAssembly (`wasm32-unknown-unknown`).

## Layout

- `package.blood` — Manifest with `caps: []` (pure) and explicit `ffi.symbols` export list.
- `domain.blood` — Domain entities (`Folder`, `Note`, `Habit`, `HabitLog`, `TodoList`, `TodoItem`, `AppState`), HLC timestamps, proleptic Gregorian calendar math (DST-free), streak calculator, Markdown checklist/tag helpers, case-insensitive search, and command dispatch.
- `crdt.blood` — Deterministic LWW-Element-Set CRDT merge engine (commutative, associative, idempotent, tombstone-aware).
- `ports.blood` — Typed effect interfaces (`Clock`, `UUIDGenerator`, `StoragePort`, `SyncTransportPort`) and deterministic in-memory test `layer`s.
- `bindings/c_abi.blood` — Stateless, thread-safe `@export` C-ABI / Wasm boundary matching `CONTRACT.md`.
- `core_tests.blood` — Unit & property tests.

## Commands

```sh
blood check
blood test
blood lint

# macOS arm64 static library + generated C header
blood build companion_core --emit staticlib --emit-header dist/companion_core.h --target macos-arm64 -o dist/libcompanion_core.a

# iOS Simulator arm64 & Device arm64 static libraries
blood build companion_core --emit staticlib --target ios-sim-arm64 -o dist/libcompanion_core_ios_sim.a
blood build companion_core --emit staticlib --target ios-arm64 -o dist/libcompanion_core_ios.a

# WebAssembly (requires `brew install lld` or `BLOOD_WASM_LD=/path/to/wasm-ld`)
blood build companion_core --emit cdylib --target wasm32-unknown-unknown -o dist/companion_core.wasm
```

## Verified C-ABI Surface (`dist/companion_core.h`)

```c
extern int32_t companion_version(void);
extern int32_t companion_dispatch(const uint8_t *state_in_ptr, size_t state_in_len, const uint8_t *cmd_in_ptr, size_t cmd_in_len, uint8_t *out_ptr, size_t out_len);
extern int32_t companion_merge(const uint8_t *local_state_ptr, size_t local_state_len, const uint8_t *remote_delta_ptr, size_t remote_delta_len, uint8_t *out_ptr, size_t out_len);
extern int32_t companion_search(const uint8_t *state_in_ptr, size_t state_in_len, const uint8_t *query_ptr, size_t query_len, uint8_t *out_ptr, size_t out_len);
extern int32_t companion_habit_stats(const uint8_t *state_in_ptr, size_t state_in_len, const uint8_t *today_key_ptr, size_t today_key_len, uint8_t *out_ptr, size_t out_len);
```
