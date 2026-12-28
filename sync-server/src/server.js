import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DeltaStore, isValidSpaceId } from "./store.js";

export const SERVICE_NAME = "bloodnote-sync";
export const SERVICE_VERSION = "0.1.0";

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_DATA_DIR = "./data";
const DEFAULT_KEEPALIVE_MS = 15_000;
const DEFAULT_MAX_BODY_BYTES = 1_048_576; // 1 MiB

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Last-Event-ID",
};

/**
 * Send a JSON response with CORS headers.
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {object} payload
 */
function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * Format a delta as a Server-Sent Event frame.
 * @param {object} delta
 * @returns {string}
 */
function formatSseDelta(delta) {
  return `event: delta\nid: ${delta.seq}\ndata: ${JSON.stringify(delta)}\n\n`;
}

/**
 * Read and parse a JSON request body with size enforcement.
 * @param {http.IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<{ ok: true, data: any } | { ok: false, status: number, error: string }>}
 */
function readJsonBody(req, maxBytes) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        resolve({ ok: false, status: 413, error: "payload_too_large" });
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        resolve({ ok: false, status: 400, error: "empty_body" });
        return;
      }
      try {
        resolve({ ok: true, data: JSON.parse(raw) });
      } catch {
        resolve({ ok: false, status: 400, error: "invalid_json" });
      }
    });

    req.on("error", () => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, status: 400, error: "request_error" });
    });
  });
}

/**
 * Validate incoming delta payload per CONTRACT.md.
 * @param {any} body
 * @returns {{ ok: true, value: { device_id: string, hlc: string, ciphertext: string, nonce: string, version: number } } | { ok: false, error: string }}
 */
function validateDeltaPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }

  for (const field of ["device_id", "hlc", "ciphertext", "nonce"]) {
    if (typeof body[field] !== "string" || body[field].trim().length === 0) {
      return { ok: false, error: `${field} must be a non-empty string` };
    }
  }

  if (
    typeof body.version !== "number" ||
    !Number.isInteger(body.version) ||
    body.version < 1
  ) {
    return { ok: false, error: "version must be a positive integer" };
  }

  return {
    ok: true,
    value: {
      device_id: body.device_id,
      hlc: body.hlc,
      ciphertext: body.ciphertext,
      nonce: body.nonce,
      version: body.version,
    },
  };
}

/**
 * Validate incoming compacted snapshot payload per habits_sync.md Section 4.
 * @param {any} body
 * @returns {{ ok: true, value: { device_id: string, base_seq: number, hlc: string, ciphertext: string, nonce: string, version: number } } | { ok: false, error: string }}
 */
function validateSnapshotPayload(body) {
  const base = validateDeltaPayload(body);
  if (!base.ok) {
    return base;
  }

  if (
    typeof body.base_seq !== "number" ||
    !Number.isFinite(body.base_seq) ||
    !Number.isSafeInteger(body.base_seq) ||
    body.base_seq < 0
  ) {
    return { ok: false, error: "base_seq must be a non-negative integer" };
  }

  return {
    ok: true,
    value: {
      ...base.value,
      base_seq: body.base_seq,
    },
  };
}

/**
 * Parse a non-negative integer `since` parameter.
 * @param {string | null | undefined} raw
 * @returns {{ ok: true, provided: boolean, value: number } | { ok: false, error: string }}
 */
function parseSince(raw) {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, provided: false, value: 0 };
  }
  if (!/^\d+$/.test(raw)) {
    return { ok: false, error: "since must be a non-negative integer" };
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num)) {
    return { ok: false, error: "since is out of safe integer range" };
  }
  return { ok: true, provided: true, value: num };
}

/**
 * Create a Bloodnote opaque encrypted delta-relay HTTP server.
 * @param {object} [options]
 * @param {string} [options.dataDir]
 * @param {number} [options.keepaliveMs]
 * @param {number} [options.maxBodyBytes]
 * @param {boolean} [options.fsync]
 */
export function createSyncServer(options = {}) {
  const dataDir = options.dataDir ?? process.env.DATA_DIR ?? DEFAULT_DATA_DIR;
  const keepaliveMs = options.keepaliveMs ?? DEFAULT_KEEPALIVE_MS;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const store = new DeltaStore({ dataDir, fsync: options.fsync ?? true });

  /** @type {Map<string, Set<{ res: http.ServerResponse, timer: NodeJS.Timeout }>>} */
  const subscribers = new Map();

  /**
   * Broadcast a newly stored delta to all SSE subscribers of that space.
   * @param {string} spaceId
   * @param {object} delta
   */
  function broadcast(spaceId, delta) {
    const clients = subscribers.get(spaceId);
    if (!clients || clients.size === 0) return;

    const frame = formatSseDelta(delta);
    for (const client of clients) {
      if (!client.res.destroyed && !client.res.writableEnded) {
        client.res.write(frame);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? "GET";
    let url;
    try {
      const baseUrl = `http://${req.headers.host ?? "localhost"}`;
      url = new URL(req.url ?? "/", baseUrl);
    } catch {
      sendJson(res, 400, { ok: false, error: "bad_request" });
      return;
    }
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (pathname === "/health") {
      if (method !== "GET") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
      });
      return;
    }

    const match = pathname.match(/^\/v1\/spaces\/([^/]+)\/(deltas|events|snapshot)$/);
    if (!match) {
      sendJson(res, 404, { ok: false, error: "not_found" });
      return;
    }

    let spaceId;
    try {
      spaceId = decodeURIComponent(match[1]);
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid_space_id" });
      return;
    }

    if (!isValidSpaceId(spaceId)) {
      sendJson(res, 400, { ok: false, error: "invalid_space_id" });
      return;
    }

    const resource = match[2];

    if (resource === "deltas") {
      if (method === "POST") {
        const parsed = await readJsonBody(req, maxBodyBytes);
        if (!parsed.ok) {
          const extra =
            parsed.status === 413 ? { Connection: "close" } : undefined;
          sendJson(res, parsed.status, { ok: false, error: parsed.error }, extra);
          return;
        }
        const validated = validateDeltaPayload(parsed.data);
        if (!validated.ok) {
          sendJson(res, 400, { ok: false, error: validated.error });
          return;
        }

        const stored = store.append(spaceId, validated.value);
        broadcast(spaceId, stored);

        sendJson(res, 201, {
          ok: true,
          seq: stored.seq,
          space_id: stored.space_id,
          received_at: stored.received_at,
        });
        return;
      }

      if (method === "GET") {
        const sinceResult = parseSince(url.searchParams.get("since"));
        if (!sinceResult.ok) {
          sendJson(res, 400, { ok: false, error: sinceResult.error });
          return;
        }
        const result = store.listSince(spaceId, sinceResult.value);
        sendJson(res, 200, {
          ok: true,
          space_id: result.space_id,
          latest_seq: result.latest_seq,
          deltas: result.deltas,
        });
        return;
      }

      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }

    if (resource === "events") {
      if (method !== "GET") {
        sendJson(res, 405, { ok: false, error: "method_not_allowed" });
        return;
      }

      const rawSince = url.searchParams.get("since");
      const rawLastEventId = req.headers["last-event-id"];
      const lastEventId = Array.isArray(rawLastEventId)
        ? rawLastEventId[0]
        : rawLastEventId;

      const sinceResult = parseSince(
        rawSince !== null && rawSince !== "" ? rawSince : lastEventId
      );
      if (!sinceResult.ok) {
        sendJson(res, 400, { ok: false, error: sinceResult.error });
        return;
      }

      res.writeHead(200, {
        ...CORS_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      res.write(": connected\n\n");

      if (sinceResult.provided) {
        const missed = store.listSince(spaceId, sinceResult.value);
        for (const delta of missed.deltas) {
          res.write(formatSseDelta(delta));
        }
      }

      const timer = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.write(": keepalive\n\n");
        }
      }, keepaliveMs);
      timer.unref();

      const client = { res, timer };
      let spaceClients = subscribers.get(spaceId);
      if (!spaceClients) {
        spaceClients = new Set();
        subscribers.set(spaceId, spaceClients);
      }
      spaceClients.add(client);

      const cleanup = () => {
        clearInterval(timer);
        const set = subscribers.get(spaceId);
        if (set) {
          set.delete(client);
          if (set.size === 0) {
            subscribers.delete(spaceId);
          }
        }
      };

      req.on("close", cleanup);
      res.on("close", cleanup);
      return;
    }

    if (resource === "snapshot") {
      if (method === "POST") {
        const parsed = await readJsonBody(req, maxBodyBytes);
        if (!parsed.ok) {
          const extra =
            parsed.status === 413 ? { Connection: "close" } : undefined;
          sendJson(res, parsed.status, { ok: false, error: parsed.error }, extra);
          return;
        }
        const validated = validateSnapshotPayload(parsed.data);
        if (!validated.ok) {
          sendJson(res, 400, { ok: false, error: validated.error });
          return;
        }

        const stored = store.saveSnapshot(spaceId, validated.value);
        sendJson(res, 201, {
          ok: true,
          space_id: stored.space_id,
          base_seq: stored.base_seq,
          received_at: stored.received_at,
        });
        return;
      }

      if (method === "GET") {
        const snapshot = store.getSnapshot(spaceId);
        sendJson(res, 200, {
          ok: true,
          space_id: spaceId,
          snapshot,
        });
        return;
      }

      sendJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }

    sendJson(res, 404, { ok: false, error: "not_found" });
  });

  /**
   * Close all active SSE streams and shut down the HTTP server cleanly.
   * @returns {Promise<void>}
   */
  function close() {
    for (const clients of subscribers.values()) {
      for (const client of clients) {
        clearInterval(client.timer);
        if (!client.res.destroyed) {
          client.res.end();
        }
      }
    }
    subscribers.clear();

    server.closeIdleConnections?.();

    return new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * Return current active SSE subscriber count (optionally for one space).
   * @param {string} [spaceId]
   * @returns {number}
   */
  function subscriberCount(spaceId) {
    if (spaceId !== undefined) {
      return subscribers.get(spaceId)?.size ?? 0;
    }
    let total = 0;
    for (const set of subscribers.values()) {
      total += set.size;
    }
    return total;
  }

  return { server, store, close, subscriberCount };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const host = process.env.HOST ?? DEFAULT_HOST;
  const dataDir = process.env.DATA_DIR ?? DEFAULT_DATA_DIR;
  const keepaliveMs = Number(process.env.KEEPALIVE_MS ?? DEFAULT_KEEPALIVE_MS);

  const { server, close } = createSyncServer({ dataDir, keepaliveMs });

  server.listen(port, host, () => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : port;
    console.log(
      `[${SERVICE_NAME}] v${SERVICE_VERSION} listening on http://${host}:${boundPort} (dataDir=${path.resolve(dataDir)})`
    );
  });

  const shutdown = () => {
    close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
