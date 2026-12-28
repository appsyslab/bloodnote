import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSyncServer } from "../src/server.js";

/**
 * Derive the canonical 256-bit AES-GCM key shared across Web (Web Crypto)
 * and Apple (CryptoKit): SHA-256("bloodnote:<spaceId>:<passphrase>").
 * @param {string} spaceId
 * @param {string} passphrase
 * @returns {Buffer}
 */
function deriveSpaceKey(spaceId, passphrase = "") {
  return crypto
    .createHash("sha256")
    .update(`bloodnote:${spaceId}:${passphrase}`, "utf8")
    .digest();
}

/**
 * Encrypt JSON payload with AES-256-GCM (ciphertext includes 16-byte tag,
 * matching Web Crypto API and CryptoKit combined representations).
 * @param {Buffer} key
 * @param {unknown} payload
 * @returns {{ ciphertext: string, nonce: string }}
 */
function encryptPayload(key, payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: Buffer.concat([encrypted, tag]).toString("base64"),
    nonce: iv.toString("base64"),
  };
}

/**
 * Decrypt AES-256-GCM payload where ciphertext has the 16-byte auth tag appended.
 * @param {Buffer} key
 * @param {string} ciphertextB64
 * @param {string} nonceB64
 * @returns {any}
 */
function decryptPayload(key, ciphertextB64, nonceB64) {
  const combined = Buffer.from(ciphertextB64, "base64");
  const iv = Buffer.from(nonceB64, "base64");
  const ciphertext = combined.subarray(0, combined.length - 16);
  const tag = combined.subarray(combined.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8"));
}

test("E2EE cross-client sync: snapshot + {kind, entity} delta over HTTP & SSE", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bloodnote-e2e-"));
  const instance = createSyncServer({
    dataDir,
    keepaliveMs: 60_000,
    fsync: false,
  });
  await new Promise((resolve) => instance.server.listen(0, "127.0.0.1", resolve));
  const { port } = instance.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const spaceId = "shared-space";
    const passphrase = "correct-horse-battery-staple";
    const keyA = deriveSpaceKey(spaceId, passphrase);
    const keyB = deriveSpaceKey(spaceId, passphrase);
    const wrongKey = deriveSpaceKey(spaceId, "wrong-passphrase");

    // 1. Client A pushes a compacted snapshot at base_seq = 0
    const snapshotState = {
      folders: [],
      notes: [],
      habits: [],
      habit_logs: [],
      todo_lists: [],
      todos: [],
      clock: 5,
    };
    const encSnap = encryptPayload(keyA, snapshotState);
    const snapRes = await fetch(`${baseUrl}/v1/spaces/${spaceId}/snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: "mac-01",
        base_seq: 0,
        hlc: "2026-12-28T06:00:00Z#0005#mac-01",
        ciphertext: encSnap.ciphertext,
        nonce: encSnap.nonce,
        version: 1,
      }),
    });
    assert.equal(snapRes.status, 201);

    // 2. Client A pushes an encrypted { kind: "note", entity: { ... } } delta
    const noteDelta = {
      kind: "note",
      entity: {
        id: "note-e2e-1",
        folder_id: null,
        title: "Cross-Client Secret Note",
        body_md: "- [x] Encrypt on client\n- [ ] Sync via SSE",
        tags: ["e2ee", "sync"],
        pinned: true,
        updated_at: "2026-12-28T06:01:00Z",
        hlc: "2026-12-28T06:01:00Z#0006#mac-01",
        deleted: false,
      },
    };
    const encDelta = encryptPayload(keyA, noteDelta);
    const deltaRes = await fetch(`${baseUrl}/v1/spaces/${spaceId}/deltas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: "mac-01",
        hlc: noteDelta.entity.hlc,
        ciphertext: encDelta.ciphertext,
        nonce: encDelta.nonce,
        version: 1,
      }),
    });
    assert.equal(deltaRes.status, 201);
    assert.equal((await deltaRes.json()).seq, 1);

    // 3. Client B pulls snapshot + deltas over HTTP and decrypts with matching key
    const pullSnap = await fetch(`${baseUrl}/v1/spaces/${spaceId}/snapshot`).then(
      (r) => r.json()
    );
    assert.equal(pullSnap.ok, true);
    assert.equal(pullSnap.snapshot.base_seq, 0);
    const decSnap = decryptPayload(
      keyB,
      pullSnap.snapshot.ciphertext,
      pullSnap.snapshot.nonce
    );
    assert.deepEqual(decSnap, snapshotState);

    const pullDeltas = await fetch(
      `${baseUrl}/v1/spaces/${spaceId}/deltas?since=${pullSnap.snapshot.base_seq}`
    ).then((r) => r.json());
    assert.equal(pullDeltas.ok, true);
    assert.equal(pullDeltas.deltas.length, 1);
    const decHttpDelta = decryptPayload(
      keyB,
      pullDeltas.deltas[0].ciphertext,
      pullDeltas.deltas[0].nonce
    );
    assert.deepEqual(decHttpDelta, noteDelta);

    // 4. Client B also receives and decrypts the same delta via SSE replay
    const controller = new AbortController();
    const sseRes = await fetch(
      `${baseUrl}/v1/spaces/${spaceId}/events?since=${pullSnap.snapshot.base_seq}`,
      { signal: controller.signal }
    );
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseRaw = "";
    while (!sseRaw.split("\n\n").some((b) => b.includes("event: delta"))) {
      const { value, done } = await reader.read();
      if (done) break;
      sseRaw += decoder.decode(value, { stream: true });
    }
    controller.abort();

    const dataLine = sseRaw
      .split("\n")
      .find((line) => line.startsWith("data:"));
    assert.ok(dataLine, "expected SSE data line");
    const sseEvent = JSON.parse(dataLine.slice(5).trim());
    const decSseDelta = decryptPayload(
      keyB,
      sseEvent.ciphertext,
      sseEvent.nonce
    );
    assert.deepEqual(decSseDelta, noteDelta);

    // 5. Wrong passphrase fails AES-GCM authentication
    assert.throws(() =>
      decryptPayload(
        wrongKey,
        pullDeltas.deltas[0].ciphertext,
        pullDeltas.deltas[0].nonce
      )
    );
    assert.throws(() =>
      decryptPayload(
        wrongKey,
        pullSnap.snapshot.ciphertext,
        pullSnap.snapshot.nonce
      )
    );
  } finally {
    await instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
