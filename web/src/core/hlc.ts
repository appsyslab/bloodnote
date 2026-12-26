// Hybrid Logical Clock matching CONTRACT.md format:
// "2026-12-26T06:00:00Z#0001#device-a" — lexicographically ordered

export function formatHlc(nowIso: string, counter: number, deviceId: string): string {
  const normalized = nowIso.replace(/\.\d{3}Z$/, 'Z');
  const padded = String(Math.max(0, counter)).padStart(6, '0');
  return `${normalized}#${padded}#${deviceId}`;
}

export function nextHlc(
  nowIso: string,
  clock: number,
  deviceId: string
): { hlc: string; clock: number } {
  const nextClock = clock + 1;
  return {
    hlc: formatHlc(nowIso, nextClock, deviceId),
    clock: nextClock,
  };
}

export function compareHlc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function extractCounterFromHlc(hlc: string): number {
  const parts = hlc.split('#');
  if (parts.length < 2) return 0;
  const n = Number.parseInt(parts[1], 10);
  return Number.isFinite(n) ? n : 0;
}
