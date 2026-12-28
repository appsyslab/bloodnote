// StoragePort adapter backed by IndexedDB v2 with graceful in-memory fallback.
// Implements habits_sync.md materialized snapshot + append-only operations log + compaction.

import { SyncDelta, WorkspaceState } from '../types/contract';

export interface PendingSyncItem {
  id: string;
  spaceId: string;
  delta: SyncDelta;
  createdAt: string;
}

export interface OperationRecord {
  op_id: string;
  space_id: string;
  entity_type: string;
  entity_id: string;
  hlc_timestamp: string;
  device_id: string;
  payload_blob: string;
  is_synced: 0 | 1;
}

export interface CompactionMeta {
  space_id: string;
  base_seq: number;
  hlc: string;
  compacted_at: string;
  pruned_ops: number;
}

export interface StoragePort {
  loadSnapshot(spaceId: string): Promise<WorkspaceState | null>;
  saveSnapshot(spaceId: string, state: WorkspaceState): Promise<void>;
  loadCursor(spaceId: string): Promise<number>;
  saveCursor(spaceId: string, seq: number): Promise<void>;
  enqueueDelta(item: PendingSyncItem): Promise<void>;
  loadPendingDeltas(spaceId: string): Promise<PendingSyncItem[]>;
  removePendingDelta(id: string): Promise<void>;
  appendOperation(op: OperationRecord): Promise<void>;
  loadOperations(spaceId: string): Promise<OperationRecord[]>;
  markOperationsSynced(opIds: string[]): Promise<void>;
  loadCompactionMeta(spaceId: string): Promise<CompactionMeta | null>;
  compactOperations(
    spaceId: string,
    state: WorkspaceState,
    hlc: string,
    baseSeq: number,
    threshold?: number
  ): Promise<number>;
  clearSpace(spaceId: string): Promise<void>;
}

const DB_NAME = 'bloodnote_db_v1';
const DB_VERSION = 2;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_CURSORS = 'cursors';
const STORE_QUEUE = 'sync_queue';
const STORE_OPERATIONS = 'operations';
const STORE_COMPACTIONS = 'compaction_meta';

export const DEFAULT_COMPACTION_THRESHOLD = 500;

class MemoryStorageAdapter implements StoragePort {
  private snapshots = new Map<string, WorkspaceState>();
  private cursors = new Map<string, number>();
  private queue = new Map<string, PendingSyncItem>();
  private operations = new Map<string, OperationRecord>();
  private compactions = new Map<string, CompactionMeta>();

  async loadSnapshot(spaceId: string): Promise<WorkspaceState | null> {
    return this.snapshots.get(spaceId) ?? null;
  }
  async saveSnapshot(spaceId: string, state: WorkspaceState): Promise<void> {
    this.snapshots.set(spaceId, state);
  }
  async loadCursor(spaceId: string): Promise<number> {
    return this.cursors.get(spaceId) ?? 0;
  }
  async saveCursor(spaceId: string, seq: number): Promise<void> {
    this.cursors.set(spaceId, seq);
  }
  async enqueueDelta(item: PendingSyncItem): Promise<void> {
    this.queue.set(item.id, item);
  }
  async loadPendingDeltas(spaceId: string): Promise<PendingSyncItem[]> {
    return Array.from(this.queue.values()).filter((i) => i.spaceId === spaceId);
  }
  async removePendingDelta(id: string): Promise<void> {
    this.queue.delete(id);
  }
  async appendOperation(op: OperationRecord): Promise<void> {
    this.operations.set(op.op_id, op);
  }
  async loadOperations(spaceId: string): Promise<OperationRecord[]> {
    return Array.from(this.operations.values())
      .filter((o) => o.space_id === spaceId)
      .sort((a, b) => (a.hlc_timestamp < b.hlc_timestamp ? -1 : 1));
  }
  async markOperationsSynced(opIds: string[]): Promise<void> {
    for (const id of opIds) {
      const existing = this.operations.get(id);
      if (existing) this.operations.set(id, { ...existing, is_synced: 1 });
    }
  }
  async loadCompactionMeta(spaceId: string): Promise<CompactionMeta | null> {
    return this.compactions.get(spaceId) ?? null;
  }
  async compactOperations(
    spaceId: string,
    state: WorkspaceState,
    hlc: string,
    baseSeq: number,
    threshold = DEFAULT_COMPACTION_THRESHOLD
  ): Promise<number> {
    const ops = await this.loadOperations(spaceId);
    if (ops.length < threshold) return 0;
    await this.saveSnapshot(spaceId, state);
    const keepCount = Math.min(50, Math.floor(threshold / 10));
    const toPrune = ops.slice(0, Math.max(0, ops.length - keepCount)).filter((o) => o.is_synced === 1);
    for (const op of toPrune) {
      this.operations.delete(op.op_id);
    }
    this.compactions.set(spaceId, {
      space_id: spaceId,
      base_seq: baseSeq,
      hlc,
      compacted_at: new Date().toISOString(),
      pruned_ops: toPrune.length,
    });
    return toPrune.length;
  }
  async clearSpace(spaceId: string): Promise<void> {
    this.snapshots.delete(spaceId);
    this.cursors.delete(spaceId);
    this.compactions.delete(spaceId);
    for (const [k, v] of this.queue) {
      if (v.spaceId === spaceId) this.queue.delete(k);
    }
    for (const [k, v] of this.operations) {
      if (v.space_id === spaceId) this.operations.delete(k);
    }
  }
}

class IndexedDBStorageAdapter implements StoragePort {
  private dbPromise: Promise<IDBDatabase>;

  constructor() {
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS);
        }
        if (!db.objectStoreNames.contains(STORE_CURSORS)) {
          db.createObjectStore(STORE_CURSORS);
        }
        if (!db.objectStoreNames.contains(STORE_QUEUE)) {
          db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_OPERATIONS)) {
          const opsStore = db.createObjectStore(STORE_OPERATIONS, { keyPath: 'op_id' });
          opsStore.createIndex('by_space', 'space_id', { unique: false });
          opsStore.createIndex('by_hlc', 'hlc_timestamp', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_COMPACTIONS)) {
          db.createObjectStore(STORE_COMPACTIONS, { keyPath: 'space_id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
  }

  private async runTx<T>(
    storeName: string,
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    });
  }

  async loadSnapshot(spaceId: string): Promise<WorkspaceState | null> {
    const res = await this.runTx<WorkspaceState | undefined>(STORE_SNAPSHOTS, 'readonly', (s) =>
      s.get(spaceId)
    );
    return res ?? null;
  }

  async saveSnapshot(spaceId: string, state: WorkspaceState): Promise<void> {
    await this.runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.put(state, spaceId));
  }

  async loadCursor(spaceId: string): Promise<number> {
    const res = await this.runTx<number | undefined>(STORE_CURSORS, 'readonly', (s) =>
      s.get(spaceId)
    );
    return typeof res === 'number' ? res : 0;
  }

  async saveCursor(spaceId: string, seq: number): Promise<void> {
    await this.runTx(STORE_CURSORS, 'readwrite', (s) => s.put(seq, spaceId));
  }

  async enqueueDelta(item: PendingSyncItem): Promise<void> {
    await this.runTx(STORE_QUEUE, 'readwrite', (s) => s.put(item));
  }

  async loadPendingDeltas(spaceId: string): Promise<PendingSyncItem[]> {
    const all = await this.runTx<PendingSyncItem[]>(STORE_QUEUE, 'readonly', (s) => s.getAll());
    return (all ?? []).filter((i) => i.spaceId === spaceId);
  }

  async removePendingDelta(id: string): Promise<void> {
    await this.runTx(STORE_QUEUE, 'readwrite', (s) => s.delete(id));
  }

  async appendOperation(op: OperationRecord): Promise<void> {
    await this.runTx(STORE_OPERATIONS, 'readwrite', (s) => s.put(op));
  }

  async loadOperations(spaceId: string): Promise<OperationRecord[]> {
    const all = await this.runTx<OperationRecord[]>(STORE_OPERATIONS, 'readonly', (s) =>
      s.index('by_space').getAll(spaceId)
    );
    return (all ?? []).sort((a, b) => (a.hlc_timestamp < b.hlc_timestamp ? -1 : 1));
  }

  async markOperationsSynced(opIds: string[]): Promise<void> {
    if (opIds.length === 0) return;
    const db = await this.dbPromise;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OPERATIONS, 'readwrite');
      const store = tx.objectStore(STORE_OPERATIONS);
      for (const id of opIds) {
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const rec = getReq.result as OperationRecord | undefined;
          if (rec) store.put({ ...rec, is_synced: 1 });
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to mark operations synced'));
    });
  }

  async loadCompactionMeta(spaceId: string): Promise<CompactionMeta | null> {
    const res = await this.runTx<CompactionMeta | undefined>(STORE_COMPACTIONS, 'readonly', (s) =>
      s.get(spaceId)
    );
    return res ?? null;
  }

  async compactOperations(
    spaceId: string,
    state: WorkspaceState,
    hlc: string,
    baseSeq: number,
    threshold = DEFAULT_COMPACTION_THRESHOLD
  ): Promise<number> {
    const ops = await this.loadOperations(spaceId);
    if (ops.length < threshold) return 0;

    await this.saveSnapshot(spaceId, state);
    const keepCount = Math.min(50, Math.floor(threshold / 10));
    const toPrune = ops
      .slice(0, Math.max(0, ops.length - keepCount))
      .filter((o) => o.is_synced === 1);

    if (toPrune.length > 0) {
      const db = await this.dbPromise;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_OPERATIONS, STORE_COMPACTIONS], 'readwrite');
        const opsStore = tx.objectStore(STORE_OPERATIONS);
        for (const op of toPrune) {
          opsStore.delete(op.op_id);
        }
        const meta: CompactionMeta = {
          space_id: spaceId,
          base_seq: baseSeq,
          hlc,
          compacted_at: new Date().toISOString(),
          pruned_ops: toPrune.length,
        };
        tx.objectStore(STORE_COMPACTIONS).put(meta);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Compaction transaction failed'));
      });
    }
    return toPrune.length;
  }

  async clearSpace(spaceId: string): Promise<void> {
    await this.runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.delete(spaceId));
    await this.runTx(STORE_CURSORS, 'readwrite', (s) => s.delete(spaceId));
    await this.runTx(STORE_COMPACTIONS, 'readwrite', (s) => s.delete(spaceId));
    const pending = await this.loadPendingDeltas(spaceId);
    for (const item of pending) {
      await this.removePendingDelta(item.id);
    }
    const ops = await this.loadOperations(spaceId);
    for (const op of ops) {
      await this.runTx(STORE_OPERATIONS, 'readwrite', (s) => s.delete(op.op_id));
    }
  }
}

export function createStorageAdapter(): StoragePort {
  try {
    if (typeof indexedDB !== 'undefined') {
      return new IndexedDBStorageAdapter();
    }
  } catch {
    // fallback below
  }
  return new MemoryStorageAdapter();
}
