// SyncTransportPort adapter implementing CONTRACT.md /sync-server protocol.
// Encrypts deltas with AES-GCM-256 before POST, subscribes via SSE EventSource,
// and cleanly queues offline mutations.

import {
  EncryptedDeltaEnvelope,
  EncryptedSnapshotEnvelope,
  RemoteDeltaRecord,
  RemoteSnapshotRecord,
  SyncDelta,
  SyncStatus,
  WorkspaceState,
} from '../types/contract';
import { decryptPayload, encryptPayload } from './crypto';

export const DEFAULT_SYNC_URL = 'http://127.0.0.1:8787';

export interface SyncAdapterOptions {
  baseUrl: string;
  spaceId: string;
  deviceId: string;
  sinceSeq: number;
  passphrase?: string;
  onRemoteDelta: (delta: SyncDelta, seq: number) => void;
  onStatusChange: (status: SyncStatus) => void;
}

export class SyncAdapter {
  private opts: SyncAdapterOptions;
  private eventSource: EventSource | null = null;
  private disposed = false;
  private reconnectTimer: number | null = null;
  public status: SyncStatus = 'offline';

  constructor(opts: SyncAdapterOptions) {
    this.opts = opts;
  }

  private setStatus(status: SyncStatus): void {
    this.status = status;
    this.opts.onStatusChange(status);
  }

  async checkHealth(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${this.opts.baseUrl}/health`, {
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  }

  async pullSince(sinceSeq: number): Promise<number> {
    try {
      const url = `${this.opts.baseUrl}/v1/spaces/${encodeURIComponent(
        this.opts.spaceId
      )}/deltas?since=${sinceSeq}`;
      const res = await fetch(url);
      if (!res.ok) return sinceSeq;
      const data = (await res.json()) as {
        ok: boolean;
        latest_seq: number;
        deltas: RemoteDeltaRecord[];
      };
      if (!data.ok || !Array.isArray(data.deltas)) return sinceSeq;

      let cursor = sinceSeq;
      for (const rec of data.deltas) {
        if (rec.seq <= cursor) continue;
        cursor = rec.seq;
        if (rec.device_id === this.opts.deviceId) continue;
        await this.handleRecord(rec);
      }
      this.opts.sinceSeq = Math.max(this.opts.sinceSeq, cursor);
      return this.opts.sinceSeq;
    } catch {
      return sinceSeq;
    }
  }

  private async handleRecord(rec: RemoteDeltaRecord): Promise<void> {
    try {
      const json = await decryptPayload(
        rec.ciphertext,
        rec.nonce,
        this.opts.spaceId,
        this.opts.passphrase
      );
      const parsed = JSON.parse(json) as SyncDelta;
      if (parsed && Array.isArray(parsed.entries)) {
        this.opts.onRemoteDelta(parsed, rec.seq);
      }
    } catch {
      // Ignore undecryptable deltas from different keys/corrupted frames
    }
  }

  async pushDelta(delta: SyncDelta): Promise<{ ok: boolean; seq?: number }> {
    try {
      const { ciphertext, nonce } = await encryptPayload(
        JSON.stringify(delta),
        this.opts.spaceId,
        this.opts.passphrase
      );
      const body: EncryptedDeltaEnvelope = {
        device_id: this.opts.deviceId,
        hlc: delta.hlc,
        ciphertext,
        nonce,
        version: 1,
      };
      const url = `${this.opts.baseUrl}/v1/spaces/${encodeURIComponent(
        this.opts.spaceId
      )}/deltas`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return { ok: false };
      const data = (await res.json()) as { ok: boolean; seq: number };
      if (typeof data.seq === 'number') {
        this.opts.sinceSeq = Math.max(this.opts.sinceSeq, data.seq);
      }
      return { ok: true, seq: data.seq };
    } catch {
      return { ok: false };
    }
  }

  async pushSnapshot(
    baseSeq: number,
    hlc: string,
    state: WorkspaceState
  ): Promise<{ ok: boolean; base_seq?: number }> {
    try {
      const { ciphertext, nonce } = await encryptPayload(
        JSON.stringify(state),
        this.opts.spaceId,
        this.opts.passphrase
      );
      const body: EncryptedSnapshotEnvelope = {
        device_id: this.opts.deviceId,
        base_seq: baseSeq,
        hlc,
        ciphertext,
        nonce,
        version: 1,
      };
      const url = `${this.opts.baseUrl}/v1/spaces/${encodeURIComponent(
        this.opts.spaceId
      )}/snapshot`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) return { ok: false };
      const data = (await res.json()) as { ok: boolean; base_seq: number };
      return { ok: data.ok, base_seq: data.base_seq };
    } catch {
      return { ok: false };
    }
  }

  async pullSnapshot(): Promise<{ state: WorkspaceState; baseSeq: number; hlc: string } | null> {
    try {
      const url = `${this.opts.baseUrl}/v1/spaces/${encodeURIComponent(
        this.opts.spaceId
      )}/snapshot`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = (await res.json()) as {
        ok: boolean;
        snapshot: RemoteSnapshotRecord | null;
      };
      if (!data.ok || !data.snapshot) return null;
      const json = await decryptPayload(
        data.snapshot.ciphertext,
        data.snapshot.nonce,
        this.opts.spaceId,
        this.opts.passphrase
      );
      const parsed = JSON.parse(json) as WorkspaceState;
      if (!parsed || !Array.isArray(parsed.notes)) return null;
      return { state: parsed, baseSeq: data.snapshot.base_seq, hlc: data.snapshot.hlc };
    } catch {
      return null;
    }
  }

  async connect(): Promise<void> {
    if (this.disposed) return;
    this.disconnect();
    this.setStatus('connecting');

    const healthy = await this.checkHealth();
    if (this.disposed) return;
    if (!healthy) {
      this.setStatus('offline');
      this.scheduleReconnect(8000);
      return;
    }

    await this.pullSince(this.opts.sinceSeq);
    if (this.disposed) return;

    try {
      const url = `${this.opts.baseUrl}/v1/spaces/${encodeURIComponent(
        this.opts.spaceId
      )}/events?since=${this.opts.sinceSeq}`;
      const es = new EventSource(url);
      this.eventSource = es;

      es.onopen = () => {
        if (!this.disposed) this.setStatus('synced');
      };

      es.addEventListener('delta', async (ev) => {
        try {
          const rec = JSON.parse((ev as MessageEvent).data) as RemoteDeltaRecord;
          if (rec.seq > this.opts.sinceSeq) {
            this.opts.sinceSeq = rec.seq;
          }
          if (rec.device_id === this.opts.deviceId) return;
          await this.handleRecord(rec);
        } catch {
          // ignore malformed SSE event
        }
      });

      es.onerror = () => {
        if (this.disposed) return;
        this.setStatus('offline');
        this.disconnect();
        this.scheduleReconnect(6000);
      };
    } catch {
      this.setStatus('offline');
      this.scheduleReconnect(8000);
    }
  }

  private scheduleReconnect(ms: number): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = window.setTimeout(() => {
      if (!this.disposed) void this.connect();
    }, ms);
  }

  disconnect(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disconnect();
  }
}
