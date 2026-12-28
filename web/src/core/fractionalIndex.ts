// Base-62 lexicographic fractional indexing (matching habits_sync.md & Blood core).
// Generates order keys like "a0", "a0V", "a1" so reordering updates a single row.

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length; // 62
const MID_INDEX = Math.floor(BASE / 2); // 31 -> 'V'

function digitIndex(ch: string): number {
  const idx = DIGITS.indexOf(ch);
  return idx === -1 ? 0 : idx;
}

/**
 * Returns a string key strictly between `a` and `b` in ASCII lexicographic order.
 * - `fracBetween(null, null)` -> `"a0"`
 * - `fracBetween("a0", null)` -> `"a1"` (or next key)
 * - `fracBetween(null, "a0")` -> `"Zz"` (or smaller key)
 * - `fracBetween("a0", "a1")` -> `"a0V"`
 */
export function fracBetween(a: string | null | undefined, b: string | null | undefined): string {
  const left = a ?? '';
  const right = b ?? '';

  if (!left && !right) return 'a0';

  if (!right) {
    // Generate strictly after `left`
    const chars = left.split('');
    for (let i = chars.length - 1; i >= 0; i--) {
      const d = digitIndex(chars[i]);
      if (d < BASE - 1) {
        chars[i] = DIGITS[d + 1];
        return chars.join('');
      }
    }
    return `${left}${DIGITS[MID_INDEX]}`;
  }

  if (!left) {
    // Generate strictly before `right`
    const chars = right.split('');
    for (let i = chars.length - 1; i >= 0; i--) {
      const d = digitIndex(chars[i]);
      if (d > 0) {
        chars[i] = DIGITS[d - 1];
        const candidate = chars.join('');
        if (candidate < right) return candidate;
      }
    }
    return `0${right}`;
  }

  if (left >= right) {
    return `${left}${DIGITS[MID_INDEX]}`;
  }

  // Standard lexicographic midpoint between `left` and `right`
  let prefix = '';
  const maxLen = Math.max(left.length, right.length);
  for (let i = 0; i <= maxLen; i++) {
    const lc = i < left.length ? digitIndex(left[i]) : 0;
    const rc = i < right.length ? digitIndex(right[i]) : BASE;

    if (rc - lc > 1) {
      const mid = Math.floor((lc + rc) / 2);
      return prefix + DIGITS[mid];
    }
    prefix += i < left.length ? left[i] : DIGITS[0];
  }

  return `${left}${DIGITS[MID_INDEX]}`;
}

export function compareSortKeys(
  a: { sort_key?: string; sort_order: number },
  b: { sort_key?: string; sort_order: number }
): number {
  const ak = a.sort_key ?? '';
  const bk = b.sort_key ?? '';
  if (ak && bk) {
    if (ak === bk) return a.sort_order - b.sort_order;
    return ak < bk ? -1 : 1;
  }
  return a.sort_order - b.sort_order;
}

export function generateInitialKeys(count: number): string[] {
  const keys: string[] = [];
  let prev: string | null = null;
  for (let i = 0; i < count; i++) {
    const next = fracBetween(prev, null);
    keys.push(next);
    prev = next;
  }
  return keys;
}
