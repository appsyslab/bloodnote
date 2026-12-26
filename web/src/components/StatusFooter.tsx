import { EngineMode, SyncStatus } from '../types/contract';

interface StatusFooterProps {
  engine: EngineMode;
  syncStatus: SyncStatus;
  pendingCount: number;
  deviceId: string;
  spaceId: string;
}

export function StatusFooter({
  engine,
  syncStatus,
  pendingCount,
  deviceId,
  spaceId,
}: StatusFooterProps) {
  const engineLabel = engine === 'wasm' ? 'Blood Wasm' : 'Core Worker (TS Mirror)';
  const syncLabel =
    syncStatus === 'synced'
      ? 'Relay connected'
      : syncStatus === 'syncing'
      ? 'Syncing…'
      : syncStatus === 'connecting'
      ? 'Connecting…'
      : syncStatus === 'error'
      ? 'Sync error'
      : 'Local only (offline)';

  return (
    <footer className="status-footer">
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <span className="engine-badge" title="Active CRDT execution engine inside Web Worker">
          <span className={`engine-dot ${engine === 'wasm' ? 'wasm' : ''}`} />
          {engineLabel}
        </span>
        <span>AES-GCM-256 · IndexedDB</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        {pendingCount > 0 && <span>{pendingCount} queued</span>}
        <span>
          {syncLabel} · {spaceId} · {deviceId}
        </span>
      </div>
    </footer>
  );
}
