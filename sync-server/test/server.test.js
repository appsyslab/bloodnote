import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSyncServer } from "../src/server.js";

/**
 * Start a temporary sync server on an ephemeral port.
 * @param {object} [opts]
 */
async function startTempServer(opts = {}) {
  const dataDir =
    opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "bloodnote-sync-"));
  const ownDataDir = !opts.dataDir;
  const instance = createSyncServer({
    dataDir,
    keepaliveMs: opts.keepaliveMs ?? 60_000,
    maxBodyBytes: opts.maxBodyBytes ?? 1_048_576,
    fsync: opts.fsync ?? false,
  });

  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const addr = instance.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    dataDir,
    instance,
    async stop() {
      await instance.close();
      if (ownDataDir) {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * Read SSE events until `predicate(events)` returns true or timeout expires.
 * @param {string} url
 * @param {object} options
 * @param {Record<string, string>} [options.headers]
 * @param {(text: string) => boolean} options.until
 * @param {number} [options.timeoutMs]
 */
async function readSse(url, { headers = {}, until, timeoutMs = 3000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let text = "";

  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (until(text)) {
        break;
      }
    }
    return text;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function parseSseDeltas(raw) {
  const events = [];
  const blocks = raw.split("\n\n");
  for (const block of blocks) {
    const lines = block.split("\n");
    let event = "";
    let id = "";
    let data = "";
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (event === "delta" && data) {
      events.push({ event, id: Number(id), data: JSON.parse(data) });
    }
  }
  return events;
}

const sampleDelta = (overrides = {}) => ({
  device_id: "web-01",
  hlc: "2026-12-26T06:00:00Z#0001#web-01",
  ciphertext: "AQIDBA==",
  nonce: "AAECAwQFBgcICQoL",
  version: 1,
  ...overrides,
});

test("GET /health returns service info with CORS headers", async () => {
  const srv = await startTempServer();
  try {
    const res = await fetch(`${srv.baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.deepEqual(body, {
      ok: true,
      service: "bloodnote-sync",
      version: "0.1.0",
    });
  } finally {
    await srv.stop();
  }
});

test("OPTIONS preflight returns 204 with CORS headers", async () => {
  const srv = await startTempServer();
  try {
    const res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas`, {
      method: "OPTIONS",
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("access-control-allow-methods"), "GET,POST,OPTIONS");
    assert.equal(res.headers.get("access-control-allow-headers"), "Content-Type, Last-Event-ID");
  } finally {
    await srv.stop();
  }
});

test("POST and GET deltas maintain independent monotonic sequences per space", async () => {
  const srv = await startTempServer();
  try {
    const p1 = await fetch(`${srv.baseUrl}/v1/spaces/alpha/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "alpha-1" })),
    });
    assert.equal(p1.status, 201);
    const r1 = await p1.json();
    assert.equal(r1.ok, true);
    assert.equal(r1.seq, 1);
    assert.equal(r1.space_id, "alpha");
    assert.ok(typeof r1.received_at === "string" && r1.received_at.length > 0);

    const p2 = await fetch(`${srv.baseUrl}/v1/spaces/alpha/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        sampleDelta({
          device_id: "ios-01",
          hlc: "2026-12-26T06:00:01Z#0001#ios-01",
          ciphertext: "alpha-2",
        })
      ),
    });
    assert.equal(p2.status, 201);
    assert.equal((await p2.json()).seq, 2);

    const pBeta = await fetch(`${srv.baseUrl}/v1/spaces/beta/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "beta-1" })),
    });
    assert.equal(pBeta.status, 201);
    assert.equal((await pBeta.json()).seq, 1);

    const getAll = await fetch(`${srv.baseUrl}/v1/spaces/alpha/deltas`);
    assert.equal(getAll.status, 200);
    const allBody = await getAll.json();
    assert.equal(allBody.ok, true);
    assert.equal(allBody.space_id, "alpha");
    assert.equal(allBody.latest_seq, 2);
    assert.equal(allBody.deltas.length, 2);
    assert.equal(allBody.deltas[0].ciphertext, "alpha-1");
    assert.equal(allBody.deltas[1].ciphertext, "alpha-2");

    const getSince = await fetch(`${srv.baseUrl}/v1/spaces/alpha/deltas?since=1`);
    assert.equal(getSince.status, 200);
    const sinceBody = await getSince.json();
    assert.equal(sinceBody.latest_seq, 2);
    assert.equal(sinceBody.deltas.length, 1);
    assert.equal(sinceBody.deltas[0].seq, 2);
    assert.equal(sinceBody.deltas[0].ciphertext, "alpha-2");

    const getEmpty = await fetch(`${srv.baseUrl}/v1/spaces/nonexistent/deltas?since=0`);
    assert.equal(getEmpty.status, 200);
    const emptyBody = await getEmpty.json();
    assert.deepEqual(emptyBody, {
      ok: true,
      space_id: "nonexistent",
      latest_seq: 0,
      deltas: [],
    });
  } finally {
    await srv.stop();
  }
});

test("deltas persist durably across server restarts", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bloodnote-persist-"));
  try {
    const srv1 = await startTempServer({ dataDir });
    await fetch(`${srv1.baseUrl}/v1/spaces/persist-space/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "first" })),
    });
    await fetch(`${srv1.baseUrl}/v1/spaces/persist-space/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "second" })),
    });
    await srv1.stop();

    const srv2 = await startTempServer({ dataDir });
    const getRes = await fetch(`${srv2.baseUrl}/v1/spaces/persist-space/deltas?since=0`);
    const body = await getRes.json();
    assert.equal(body.latest_seq, 2);
    assert.equal(body.deltas.length, 2);
    assert.equal(body.deltas[0].ciphertext, "first");
    assert.equal(body.deltas[1].ciphertext, "second");

    const postRes = await fetch(`${srv2.baseUrl}/v1/spaces/persist-space/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "third" })),
    });
    assert.equal((await postRes.json()).seq, 3);
    await srv2.stop();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("validation rejects invalid payloads, spaceIds, since params, and oversized bodies", async () => {
  const srv = await startTempServer({ maxBodyBytes: 256 });
  try {
    // Missing field
    let res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: "web-01" }),
    });
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");

    // Whitespace-only required field
    res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ device_id: "   " })),
    });
    assert.equal(res.status, 400);

    // Invalid version
    res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ version: 0 })),
    });
    assert.equal(res.status, 400);

    // Invalid JSON
    res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    assert.equal(res.status, 400);

    // Oversized payload
    res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "x".repeat(512) })),
    });
    assert.equal(res.status, 413);

    // Invalid spaceId (encoded slash / dot-dot)
    res = await fetch(`${srv.baseUrl}/v1/spaces/..%2Fsecret/deltas`);
    assert.equal(res.status, 400);

    // Invalid since
    res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas?since=-1`);
    assert.equal(res.status, 400);

    res = await fetch(`${srv.baseUrl}/v1/spaces/demo/deltas?since=abc`);
    assert.equal(res.status, 400);

    // Unknown route
    res = await fetch(`${srv.baseUrl}/does-not-exist`);
    assert.equal(res.status, 404);

    // Method not allowed
    res = await fetch(`${srv.baseUrl}/health`, { method: "POST" });
    assert.equal(res.status, 405);
  } finally {
    await srv.stop();
  }
});

test("SSE /events replays deltas after since and streams live updates without cross-space leaks", async () => {
  const srv = await startTempServer();
  try {
    await fetch(`${srv.baseUrl}/v1/spaces/room1/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "old-1" })),
    });
    await fetch(`${srv.baseUrl}/v1/spaces/room1/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "old-2" })),
    });

    const ssePromise = readSse(`${srv.baseUrl}/v1/spaces/room1/events?since=1`, {
      until: (text) => parseSseDeltas(text).length >= 2,
    });

    // Wait briefly for replay to establish, then post to another space and target space.
    await new Promise((r) => setTimeout(r, 80));
    await fetch(`${srv.baseUrl}/v1/spaces/room2/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "other-space" })),
    });
    await fetch(`${srv.baseUrl}/v1/spaces/room1/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "live-3" })),
    });

    const raw = await ssePromise;
    const events = parseSseDeltas(raw);
    assert.equal(events.length, 2);
    assert.equal(events[0].id, 2);
    assert.equal(events[0].data.ciphertext, "old-2");
    assert.equal(events[1].id, 3);
    assert.equal(events[1].data.ciphertext, "live-3");
  } finally {
    await srv.stop();
  }
});

test("SSE /events supports Last-Event-ID replay and emits keepalive comments", async () => {
  const srv = await startTempServer({ keepaliveMs: 50 });
  try {
    await fetch(`${srv.baseUrl}/v1/spaces/ka/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "one" })),
    });
    await fetch(`${srv.baseUrl}/v1/spaces/ka/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleDelta({ ciphertext: "two" })),
    });

    const raw = await readSse(`${srv.baseUrl}/v1/spaces/ka/events`, {
      headers: { "Last-Event-ID": "1" },
      until: (text) =>
        parseSseDeltas(text).length >= 1 && text.includes(": keepalive\n\n"),
    });

    const events = parseSseDeltas(raw);
    assert.equal(events.length, 1);
    assert.equal(events[0].id, 2);
    assert.equal(events[0].data.ciphertext, "two");
    assert.match(raw, /: keepalive\n\n/);
  } finally {
    await srv.stop();
  }
});

test("recovery skips corrupt trailing JSONL line without newline and keeps subsequent appends valid", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bloodnote-corrupt-"));
  try {
    const filePath = path.join(dataDir, "recover.jsonl");
    const validLine = JSON.stringify({
      seq: 1,
      space_id: "recover",
      device_id: "web-01",
      hlc: "2026-12-26T06:00:00Z#0001#web-01",
      ciphertext: "ok-1",
      nonce: "AAECAwQFBgcICQoL",
      version: 1,
      received_at: "2026-12-26T06:00:00.000Z",
    });
    // Deliberately append a truncated/corrupt line with NO trailing newline
    fs.writeFileSync(filePath, `${validLine}\n{"seq":2,"truncated":`, "utf8");

    const srv = await startTempServer({ dataDir });
    try {
      const postRes = await fetch(`${srv.baseUrl}/v1/spaces/recover/deltas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sampleDelta({ ciphertext: "ok-2" })),
      });
      assert.equal(postRes.status, 201);
      assert.equal((await postRes.json()).seq, 2);
    } finally {
      await srv.stop();
    }

    // Restart again to verify the newly appended line was written cleanly on its own line
    const srv2 = await startTempServer({ dataDir });
    try {
      const getRes = await fetch(`${srv2.baseUrl}/v1/spaces/recover/deltas?since=0`);
      const body = await getRes.json();
      assert.equal(body.latest_seq, 2);
      assert.equal(body.deltas.length, 2);
      assert.equal(body.deltas[0].ciphertext, "ok-1");
      assert.equal(body.deltas[1].ciphertext, "ok-2");
    } finally {
      await srv2.stop();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("concurrent POSTs assign strictly unique monotonic seq values", async () => {
  const srv = await startTempServer();
  try {
    const count = 20;
    const responses = await Promise.all(
      Array.from({ length: count }, (_, i) =>
        fetch(`${srv.baseUrl}/v1/spaces/concurrent/deltas`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sampleDelta({ ciphertext: `c-${i}` })),
        }).then(async (res) => {
          assert.equal(res.status, 201);
          return res.json();
        })
      )
    );

    const seqs = responses.map((r) => r.seq).sort((a, b) => a - b);
    assert.deepEqual(
      seqs,
      Array.from({ length: count }, (_, i) => i + 1)
    );

    const listRes = await fetch(`${srv.baseUrl}/v1/spaces/concurrent/deltas?since=0`);
    const listBody = await listRes.json();
    assert.equal(listBody.latest_seq, count);
    assert.equal(listBody.deltas.length, count);
  } finally {
    await srv.stop();
  }
});

test("SSE ?since= takes precedence over Last-Event-ID and cleans up disconnected subscribers", async () => {
  const srv = await startTempServer();
  try {
    for (let i = 1; i <= 3; i++) {
      await fetch(`${srv.baseUrl}/v1/spaces/prec/deltas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sampleDelta({ ciphertext: `m-${i}` })),
      });
    }

    const raw = await readSse(`${srv.baseUrl}/v1/spaces/prec/events?since=2`, {
      headers: { "Last-Event-ID": "0" },
      until: (text) => parseSseDeltas(text).length >= 1,
    });

    const events = parseSseDeltas(raw);
    assert.equal(events.length, 1);
    assert.equal(events[0].id, 3);
    assert.equal(events[0].data.ciphertext, "m-3");

    // Allow close event to propagate and confirm subscriber entry is removed
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(srv.instance.subscriberCount("prec"), 0);
    assert.equal(srv.instance.subscriberCount(), 0);
  } finally {
    await srv.stop();
  }
});

test("graceful close terminates active SSE streams cleanly", async () => {
  const srv = await startTempServer({ keepaliveMs: 5000 });
  const controller = new AbortController();
  const res = await fetch(`${srv.baseUrl}/v1/spaces/shutdown/events`, {
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  await reader.read(); // read initial ": connected\n\n"
  assert.equal(srv.instance.subscriberCount("shutdown"), 1);

  await srv.stop();
  assert.equal(srv.instance.subscriberCount(), 0);

  // Stream should end cleanly after server close
  const { done } = await reader.read();
  assert.equal(done, true);
  controller.abort();
});

test("snapshot endpoints support GET null, atomic POST overwrite, validation, CORS, and restart durability", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bloodnote-snap-"));
  try {
    const srv1 = await startTempServer({ dataDir, maxBodyBytes: 512 });
    try {
      // Missing snapshot returns null
      let res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.deepEqual(await res.json(), {
        ok: true,
        space_id: "snap",
        snapshot: null,
      });

      // OPTIONS preflight
      res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`, {
        method: "OPTIONS",
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");

      // Reject invalid base_seq values
      for (const badSeq of [-1, 1.5, "10", null, undefined]) {
        res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            sampleDelta({ base_seq: badSeq, ciphertext: "snap-bad" })
          ),
        });
        assert.equal(res.status, 400);
      }

      // Reject unsupported method & oversized payload
      res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`, {
        method: "DELETE",
      });
      assert.equal(res.status, 405);

      res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          sampleDelta({ base_seq: 1, ciphertext: "x".repeat(600) })
        ),
      });
      assert.equal(res.status, 413);

      // Save initial snapshot (base_seq: 0 is valid)
      res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          sampleDelta({ base_seq: 0, ciphertext: "snap-v1" })
        ),
      });
      assert.equal(res.status, 201);
      const r1 = await res.json();
      assert.equal(r1.ok, true);
      assert.equal(r1.space_id, "snap");
      assert.equal(r1.base_seq, 0);
      assert.ok(typeof r1.received_at === "string" && r1.received_at.length > 0);

      // Overwrite with newer compacted snapshot
      res = await fetch(`${srv1.baseUrl}/v1/spaces/snap/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          sampleDelta({ base_seq: 42, ciphertext: "snap-v2" })
        ),
      });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).base_seq, 42);
    } finally {
      await srv1.stop();
    }

    // Confirm durable across restart and no leftover .tmp files
    const files = fs.readdirSync(dataDir);
    assert.ok(files.includes("snap.snapshot.json"));
    assert.equal(
      files.some((f) => f.endsWith(".tmp")),
      false
    );

    const srv2 = await startTempServer({ dataDir });
    try {
      const res = await fetch(`${srv2.baseUrl}/v1/spaces/snap/snapshot`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.space_id, "snap");
      assert.equal(body.snapshot.base_seq, 42);
      assert.equal(body.snapshot.ciphertext, "snap-v2");
      assert.equal(body.snapshot.device_id, "web-01");
      assert.equal(body.snapshot.version, 1);
    } finally {
      await srv2.stop();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
