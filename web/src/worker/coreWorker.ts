/// <reference lib="webworker" />

// Dedicated Web Worker hosting the Bloodnote Core.
// Attempts to load `/companion_core.wasm` (matching CONTRACT.md C-ABI exports).
// Falls back seamlessly to the 1:1 TypeScript mirror when Wasm is not yet built.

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

function callWasmBinary(
  fn: (aPtr: number, aLen: number, bPtr: number, bLen: number, outPtr: number, outCap: number) => number,
  aStr: string,
  bStr: string
): string | null {
  const w = wasmExports;
  if (!w || !w.malloc || !w.free) return null;
  const aBytes = textEncoder.encode(aStr);
  const bBytes = textEncoder.encode(bStr);
  const outCap = Math.max(64 * 1024, (aBytes.length + bBytes.length) * 4);

  const aPtr = w.malloc(aBytes.length);
  const bPtr = w.malloc(bBytes.length);
  const outPtr = w.malloc(outCap);
  try {
    const mem = new Uint8Array(w.memory.buffer);
    mem.set(aBytes, aPtr);
    mem.set(bBytes, bPtr);
    const written = fn(aPtr, aBytes.length, bPtr, bBytes.length, outPtr, outCap);
    if (written < 0) return null;
    const outMem = new Uint8Array(w.memory.buffer, outPtr, written);
    return textDecoder.decode(outMem);
  } catch {
    return null;
  } finally {
    w.free(aPtr);
    w.free(bPtr);
    w.free(outPtr);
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
          if (out) res = JSON.parse(out) as CoreResponse;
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
          if (out) res = JSON.parse(out) as CoreResponse;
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
            if (Array.isArray(parsed)) hits = parsed as SearchHit[];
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
        if (mode === 'wasm' && wasmExports && typeof wasmExports.companion_habit_stats === 'function') {
          const out = callWasmBinary(
            wasmExports.companion_habit_stats,
            JSON.stringify(msg.state ?? emptyState()),
            msg.today_key
          );
          if (out) {
            const parsed = JSON.parse(out);
            if (Array.isArray(parsed)) stats = parsed as HabitStats[];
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
