// StoragePort adapter backed by IndexedDB with graceful in-memory fallback.

import { SyncDelta, WorkspaceState } from '../types/contract';

export interface PendingSyncItem {
  id: string;
  spaceId: string;
  delta: SyncDelta;
  createdAt: string;
}

export interface StoragePort {
  loadSnapshot(spaceId: string): Promise<WorkspaceState | null>;
  saveSnapshot(spaceId: string, state: WorkspaceState): Promise<void>;
  loadCursor(spaceId: string): Promise<number>;
  saveCursor(spaceId: string, seq: number): Promise<void>;
  enqueueDelta(item: PendingSyncItem): Promise<void>;
  loadPendingDeltas(spaceId: string): Promise<PendingSyncItem[]>;
  removePendingDelta(id: string): Promise<void>;
  clearSpace(spaceId: string): Promise<void>;
}

const DB_NAME = 'bloodnote_db_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_CURSORS = 'cursors';
const STORE_QUEUE = 'sync_queue';

class MemoryStorageAdapter implements StoragePort {
  private snapshots = new Map<string, WorkspaceState>();
  private cursors = new Map<string, number>();
  private queue = new Map<string, PendingSyncItem>();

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
  async clearSpace(spaceId: string): Promise<void> {
    this.snapshots.delete(spaceId);
    this.cursors.delete(spaceId);
    for (const [k, v] of this.queue) {
      if (v.spaceId === spaceId) this.queue.delete(k);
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

  async clearSpace(spaceId: string): Promise<void> {
    await this.runTx(STORE_SNAPSHOTS, 'readwrite', (s) => s.delete(spaceId));
    await this.runTx(STORE_CURSORS, 'readwrite', (s) => s.delete(spaceId));
    const pending = await this.loadPendingDeltas(spaceId);
    for (const item of pending) {
      await this.removePendingDelta(item.id);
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
