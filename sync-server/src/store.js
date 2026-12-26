import fs from "node:fs";
import path from "node:path";

const SPACE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Validate a space identifier so it is safe to use as a filename.
 * @param {string} spaceId
 * @returns {boolean}
 */
export function isValidSpaceId(spaceId) {
  return (
    typeof spaceId === "string" &&
    SPACE_ID_RE.test(spaceId) &&
    spaceId !== "." &&
    spaceId !== ".." &&
    !spaceId.includes("..")
  );
}

/**
 * Durable per-space append-only JSONL delta store.
 * Each space is persisted to `<dataDir>/<spaceId>.jsonl`.
 */
export class DeltaStore {
  /**
   * @param {object} [options]
   * @param {string} [options.dataDir]
   * @param {boolean} [options.fsync]
   */
  constructor(options = {}) {
    this.dataDir = path.resolve(options.dataDir ?? "./data");
    this.fsync = options.fsync ?? true;
    /** @type {Map<string, { latestSeq: number, deltas: Array<object> }>} */
    this.spaces = new Map();
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  /**
   * @param {string} spaceId
   * @returns {string}
   */
  #filePath(spaceId) {
    return path.join(this.dataDir, `${spaceId}.jsonl`);
  }

  /**
   * Lazily load a space's JSONL log into memory.
   * @param {string} spaceId
   * @returns {{ latestSeq: number, deltas: Array<object> }}
   */
  #loadSpace(spaceId) {
    const cached = this.spaces.get(spaceId);
    if (cached) {
      return cached;
    }

    const filePath = this.#filePath(spaceId);
    /** @type {Array<object>} */
    const deltas = [];
    let latestSeq = 0;

    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf8");
      const lines = content.split("\n");
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          if (
            parsed &&
            typeof parsed.seq === "number" &&
            Number.isInteger(parsed.seq) &&
            parsed.seq >= 1
          ) {
            deltas.push(parsed);
            if (parsed.seq > latestSeq) {
              latestSeq = parsed.seq;
            }
          }
        } catch {
          // Skip malformed trailing/corrupted line so recovery remains resilient.
        }
      }

      // If a crash left a partial/corrupt trailing line without a newline,
      // insert a newline separator so the next append stays valid JSONL.
      if (content.length > 0 && !content.endsWith("\n")) {
        const fd = fs.openSync(filePath, "a");
        try {
          fs.writeSync(fd, "\n", undefined, "utf8");
          if (this.fsync) {
            fs.fsyncSync(fd);
          }
        } finally {
          fs.closeSync(fd);
        }
      }
    }

    const state = { latestSeq, deltas };
    this.spaces.set(spaceId, state);
    return state;
  }

  /**
   * Append an encrypted opaque delta durably with a monotonic per-space `seq`.
   * @param {string} spaceId
   * @param {{ device_id: string, hlc: string, ciphertext: string, nonce: string, version: number }} input
   * @returns {object}
   */
  append(spaceId, input) {
    const state = this.#loadSpace(spaceId);
    const seq = state.latestSeq + 1;
    const receivedAt = new Date().toISOString();

    const record = {
      seq,
      space_id: spaceId,
      device_id: input.device_id,
      hlc: input.hlc,
      ciphertext: input.ciphertext,
      nonce: input.nonce,
      version: input.version,
      received_at: receivedAt,
    };

    const filePath = this.#filePath(spaceId);
    const line = `${JSON.stringify(record)}\n`;
    const fd = fs.openSync(filePath, "a");
    try {
      fs.writeSync(fd, line, undefined, "utf8");
      if (this.fsync) {
        fs.fsyncSync(fd);
      }
    } finally {
      fs.closeSync(fd);
    }

    state.latestSeq = seq;
    state.deltas.push(record);
    return record;
  }

  /**
   * Return all deltas for a space with `seq > since`.
   * @param {string} spaceId
   * @param {number} [since=0]
   * @returns {{ space_id: string, latest_seq: number, deltas: Array<object> }}
   */
  listSince(spaceId, since = 0) {
    const state = this.#loadSpace(spaceId);
    const deltas =
      since <= 0 ? [...state.deltas] : state.deltas.filter((d) => d.seq > since);
    return {
      space_id: spaceId,
      latest_seq: state.latestSeq,
      deltas,
    };
  }
}
