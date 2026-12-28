# Bloodnote Sync Server

Lightweight, **zero-dependency** opaque encrypted delta-relay server for Bloodnote. It stores client-encrypted CRDT deltas per space in durable append-only JSONL files and fans them out in real time over Server-Sent Events (SSE).

The server never interprets domain logic or plaintext — end-to-end encryption (AES-GCM-256 via Web Crypto / CryptoKit) and deterministic conflict resolution (Blood Core LWW-Element-Set) live entirely on clients.

## Requirements

- Node.js `>= 20` (tested on Node `v25.9.0`)
- No `npm install` required

## Quick Start

```bash
cd sync-server
npm start
```

The server listens on `http://0.0.0.0:8787` and stores per-space logs in `./data/<spaceId>.jsonl`.

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | Port to bind |
| `HOST` | `0.0.0.0` | Host interface to bind |
| `DATA_DIR` | `./data` | Directory for durable per-space JSONL delta logs |
| `KEEPALIVE_MS` | `15000` | Interval for SSE `: keepalive` heartbeat comments |

### Running Tests

```bash
npm test
```

## API

All responses include CORS headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET,POST,OPTIONS`, `Access-Control-Allow-Headers: Content-Type, Last-Event-ID`).

- **`GET /health`** -> `200 OK`
  ```json
  { "ok": true, "service": "bloodnote-sync", "version": "0.1.0" }
  ```
- **`POST /v1/spaces/:spaceId/deltas`** -> `201 Created`
  - Request body:
    ```json
    {
      "device_id": "web-01",
      "hlc": "2026-12-26T06:00:00Z#0001#web-01",
      "ciphertext": "<base64>",
      "nonce": "<base64>",
      "version": 1
    }
    ```
  - Response:
    ```json
    { "ok": true, "seq": 1, "space_id": "demo", "received_at": "2026-12-26T06:00:00.123Z" }
    ```
- **`GET /v1/spaces/:spaceId/deltas?since=<seq>`** -> `200 OK`
  ```json
  { "ok": true, "space_id": "demo", "latest_seq": 1, "deltas": [ ... ] }
  ```
- **`GET /v1/spaces/:spaceId/events?since=<seq>`** -> `200 OK` (`text/event-stream`)
  - Replays deltas after `since` (or `Last-Event-ID` header), then streams live updates:
    ```text
    event: delta
    id: 1
    data: {"seq":1,"space_id":"demo",...}
    ```
  - Emits periodic `: keepalive` comments and sets `X-Accel-Buffering: no`.
- **`POST /v1/spaces/:spaceId/snapshot`** -> `201 Created`
  - Persists the latest compacted encrypted snapshot atomically per space (`./data/<spaceId>.snapshot.json`, temp file + `fsync` + rename).
  - Request body:
    ```json
    {
      "device_id": "web-01",
      "base_seq": 42,
      "hlc": "2026-12-26T06:00:00Z#0042#web-01",
      "ciphertext": "<base64>",
      "nonce": "<base64>",
      "version": 1
    }
    ```
  - Response:
    ```json
    { "ok": true, "space_id": "demo", "base_seq": 42, "received_at": "2026-12-26T06:00:00.123Z" }
    ```
- **`GET /v1/spaces/:spaceId/snapshot`** -> `200 OK`
  - Returns the latest compacted snapshot, or `null` when none exists yet:
    ```json
    { "ok": true, "space_id": "demo", "snapshot": { ... } | null }
    ```

## Deploying Behind TLS

Keep the relay bound to `127.0.0.1` in production and terminate TLS at the edge.

### Caddy

```caddyfile
sync.bloodnote.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

(`flush_interval -1` disables response buffering so SSE deltas arrive immediately.)

### Cloudflare Tunnel

```bash
PORT=8787 HOST=127.0.0.1 DATA_DIR=/var/lib/bloodnote-sync node src/server.js
cloudflared tunnel --url http://127.0.0.1:8787
```

## Future Migration: Blood `pkg/http`

Once Blood exits pre-alpha and `pkg/http` stabilizes for long-running production servers, this thin relay can be swapped directly for a native Blood binary implementing the exact same 4-endpoint contract behind Caddy/Cloudflare TLS, with zero client changes required.
