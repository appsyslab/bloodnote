/// <reference lib="webworker" />

// Dedicated Web Worker hosting the Bloodnote Core.
// Loads `/companion_core.wasm` (compiled from pure Blood v0.0.23 core, zero imports).
// Falls back cleanly to the 1:1 TypeScript mirror when Wasm is unavailable or for
// command/delta shapes not yet handled by the Wasm build.

import {
  computeHabitStats,
  dispatchCommand,
  emptyState,
  mergeDelta,
  searchWorkspace,
} from '../core/engine';
import {
  CommandEnvelope,
  CoreResponse,
  EngineMode,
  HabitStats,
  SearchHit,
  SyncDelta,
  WorkspaceState,
} from '../types/contract';

interface WasmCoreExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  companion_version: () => number;
  companion_dispatch: (
    statePtr: number,
    stateLen: number,
    cmdPtr: number,
    cmdLen: number,
    outPtr: number,
    outCap: number
  ) => number;
  companion_merge: (
    statePtr: number,
    stateLen: number,
    deltaPtr: number,
    deltaLen: number,
    outPtr: number,
    outCap: number
  ) => number;
  companion_search: (
    statePtr: number,
    stateLen: number,
    queryPtr: number,
    queryLen: number,
    outPtr: number,
    outCap: number
  ) => number;
  companion_habit_stats: (
    statePtr: number,
    stateLen: number,
    todayPtr: number,
    todayLen: number,
    outPtr: number,
    outCap: number
  ) => number;
  // Blood v0.0.23 2-arg allocator
  blood_alloc?: (size: number, align: number) => number;
  blood_free?: (ptr: number, size: number) => void;
  // Optional libc fallback allocator
  malloc?: (size: number) => number;
  free?: (ptr: number) => void;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let wasmExports: WasmCoreExports | null = null;
let wasmInitPromise: Promise<EngineMode> | null = null;

async function tryInitWasm(): Promise<EngineMode> {
  try {
    const res = await fetch('/companion_core.wasm', { cache: 'no-cache' });
    if (!res.ok) return 'ts-mirror';
    const contentType = res.headers.get('content-type') || '';
    // Avoid attempting to compile Vite's SPA HTML fallback as Wasm
    if (contentType.includes('text/html')) return 'ts-mirror';
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength < 8) return 'ts-mirror';
    const magic = new Uint8Array(bytes, 0, 4);
    if (magic[0] !== 0x00 || magic[1] !== 0x61 || magic[2] !== 0x73 || magic[3] !== 0x6d) {
      return 'ts-mirror';
    }
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const exports = instance.exports as unknown as WasmCoreExports;
    if (typeof exports.__wasm_call_ctors === 'function') {
      exports.__wasm_call_ctors();
    }
    if (
      typeof exports.companion_version === 'function' &&
      typeof exports.companion_dispatch === 'function' &&
      typeof exports.companion_merge === 'function' &&
      exports.companion_version() === 1 &&
      exports.memory
    ) {
      wasmExports = exports;
      return 'wasm';
    }
  } catch {
    // Graceful fallback to TS mirror
  }
  wasmExports = null;
  return 'ts-mirror';
}

function ensureInit(): Promise<EngineMode> {
  if (!wasmInitPromise) {
    wasmInitPromise = tryInitWasm();
  }
  return wasmInitPromise;
}

function allocBuffer(w: WasmCoreExports, size: number): { ptr: number; size: number } | null {
  const safeSize = Math.max(1, size);
  if (typeof w.blood_alloc === 'function' && typeof w.blood_free === 'function') {
    const ptr = w.blood_alloc(safeSize, 8);
    return ptr ? { ptr, size: safeSize } : null;
  }
  if (typeof w.malloc === 'function' && typeof w.free === 'function') {
    const ptr = w.malloc(safeSize);
    return ptr ? { ptr, size: safeSize } : null;
  }
  return null;
}

function freeBuffer(w: WasmCoreExports, buf: { ptr: number; size: number }): void {
  if (typeof w.blood_free === 'function') {
    w.blood_free(buf.ptr, buf.size);
  } else if (typeof w.free === 'function') {
    w.free(buf.ptr);
  }
}

function callWasmBinary(
  fn: (
    aPtr: number,
    aLen: number,
    bPtr: number,
    bLen: number,
    outPtr: number,
    outCap: number
  ) => number,
  aStr: string,
  bStr: string
): string | null {
  const w = wasmExports;
  if (!w) return null;

  const aBytes = textEncoder.encode(aStr);
  const bBytes = textEncoder.encode(bStr);
  let outCap = Math.max(64 * 1024, (aBytes.length + bBytes.length) * 4);

  const aBuf = allocBuffer(w, aBytes.length);
  const bBuf = allocBuffer(w, bBytes.length);
  if (!aBuf || !bBuf) {
    if (aBuf) freeBuffer(w, aBuf);
    if (bBuf) freeBuffer(w, bBuf);
    return null;
  }

  try {
    // Re-read memory.buffer after every allocation in case Wasm memory grew
    new Uint8Array(w.memory.buffer).set(aBytes, aBuf.ptr);
    new Uint8Array(w.memory.buffer).set(bBytes, bBuf.ptr);

    for (let attempt = 0; attempt < 3; attempt++) {
      const outBuf = allocBuffer(w, outCap);
      if (!outBuf) return null;
      try {
        const written = fn(aBuf.ptr, aBytes.length, bBuf.ptr, bBytes.length, outBuf.ptr, outCap);
        if (written === -2) {
          // Buffer too small: double and retry
          outCap *= 2;
          continue;
        }
        if (written < 0) return null;
        const outMem = new Uint8Array(w.memory.buffer, outBuf.ptr, written);
        return textDecoder.decode(outMem);
      } finally {
        freeBuffer(w, outBuf);
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    freeBuffer(w, aBuf);
    freeBuffer(w, bBuf);
  }
}

export type WorkerRequest =
  | { id: number; op: 'init' }
  | { id: number; op: 'dispatch'; state: WorkspaceState; cmd: CommandEnvelope }
  | { id: number; op: 'merge'; state: WorkspaceState; delta: SyncDelta }
  | { id: number; op: 'search'; state: WorkspaceState; query: string }
  | { id: number; op: 'habit_stats'; state: WorkspaceState; today_key: string };

export type WorkerReply =
  | { id: number; ok: true; engine: EngineMode; result: unknown }
  | { id: number; ok: false; engine: EngineMode; error: string };

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  const mode = await ensureInit();

  try {
    switch (msg.op) {
      case 'init': {
        const reply: WorkerReply = { id: msg.id, ok: true, engine: mode, result: { mode } };
        self.postMessage(reply);
        break;
      }
      case 'dispatch': {
        let res: CoreResponse | null = null;
        if (mode === 'wasm' && wasmExports) {
          const out = callWasmBinary(
            wasmExports.companion_dispatch,
            JSON.stringify(msg.state ?? emptyState()),
            JSON.stringify(msg.cmd)
          );
          if (out) {
            const parsed = JSON.parse(out) as CoreResponse;
            if (parsed && typeof parsed.ok === 'boolean' && parsed.state) {
              res = parsed;
            }
          }
        }
        if (!res) {
          res = dispatchCommand(msg.state ?? emptyState(), msg.cmd);
        }
        const reply: WorkerReply = { id: msg.id, ok: true, engine: mode, result: res };
        self.postMessage(reply);
        break;
      }
      case 'merge': {
        let res: CoreResponse | null = null;
        if (mode === 'wasm' && wasmExports) {
          const out = callWasmBinary(
            wasmExports.companion_merge,
            JSON.stringify(msg.state ?? emptyState()),
            JSON.stringify(msg.delta)
          );
          if (out) {
            const parsed = JSON.parse(out) as CoreResponse;
            // Only accept Wasm merge if it returned a valid envelope with applied delta
            // (Web's { kind, entity } delta shape may not be parsed by Blood's { entity, payload } delta parser).
            if (parsed && parsed.ok && parsed.state && parsed.delta && parsed.delta.entries.length > 0) {
              res = parsed;
            }
          }
        }
        if (!res) {
          res = mergeDelta(msg.state ?? emptyState(), msg.delta);
        }
        const reply: WorkerReply = { id: msg.id, ok: true, engine: mode, result: res };
        self.postMessage(reply);
        break;
      }
      case 'search': {
        let hits: SearchHit[] | null = null;
        if (mode === 'wasm' && wasmExports && typeof wasmExports.companion_search === 'function') {
          const out = callWasmBinary(
            wasmExports.companion_search,
            JSON.stringify(msg.state ?? emptyState()),
            msg.query
          );
          if (out) {
            const parsed = JSON.parse(out);
            if (Array.isArray(parsed)) {
              hits = parsed as SearchHit[];
            } else if (parsed && Array.isArray(parsed.hits)) {
              hits = parsed.hits as SearchHit[];
            }
          }
        }
        if (!hits) {
          hits = searchWorkspace(msg.state ?? emptyState(), msg.query);
        }
        const reply: WorkerReply = { id: msg.id, ok: true, engine: mode, result: hits };
        self.postMessage(reply);
        break;
      }
      case 'habit_stats': {
        let stats: HabitStats[] | null = null;
        if (
          mode === 'wasm' &&
          wasmExports &&
          typeof wasmExports.companion_habit_stats === 'function'
        ) {
          const out = callWasmBinary(
            wasmExports.companion_habit_stats,
            JSON.stringify(msg.state ?? emptyState()),
            msg.today_key
          );
          if (out) {
            const parsed = JSON.parse(out);
            if (Array.isArray(parsed)) {
              stats = parsed as HabitStats[];
            } else if (parsed && Array.isArray(parsed.habit_stats)) {
              stats = parsed.habit_stats as HabitStats[];
            }
          }
        }
        if (!stats) {
          stats = computeHabitStats(msg.state ?? emptyState(), msg.today_key);
        }
        const reply: WorkerReply = { id: msg.id, ok: true, engine: mode, result: stats };
        self.postMessage(reply);
        break;
      }
    }
  } catch (err) {
    const reply: WorkerReply = {
      id: msg.id,
      ok: false,
      engine: mode,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(reply);
  }
};
