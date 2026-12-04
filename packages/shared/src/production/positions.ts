import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function positionBetween(before: string | null, after: string | null): string {
  try {
    const result = generateKeyBetween(before, after);
    if (result.length <= 256) return result;
  } catch {
    // Concurrent moves can leave two neighbors at the same position.
  }
  throw new Error('There is no room between these items. Move a neighboring item first.');
}

export const isPosition = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9]{2,256}$/.test(value)) return false;
  try { generateKeyBetween(value, null); return true; } catch { return false; }
};

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE62_NONZERO = BASE62.slice(1);

function randomJitter(len = 6): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) {
    const alphabet = i === len - 1 ? BASE62_NONZERO : BASE62;
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Allocate a fractional position strictly between `before` and `after` that avoids
 * any `occupied` keys (including deleted items) and appends random base-62 jitter
 * when space allows so concurrent creations/duplicates never collide.
 */
export function jitteredPositionBetween(
  before: string | null,
  after: string | null,
  occupied?: ReadonlySet<string>,
): string {
  let base = positionBetween(before, after);
  if (after !== null && after.startsWith(base)) {
    try {
      const stepped = generateKeyBetween(before, base);
      if (stepped.length <= 256 && (!before || compare(before, stepped) < 0) && compare(stepped, after) < 0) {
        base = stepped;
      }
    } catch {
      // Keep base if stepping fails near max length.
    }
  }
  const jitterLen = Math.min(6, 256 - base.length);
  if (jitterLen > 0) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = base + randomJitter(jitterLen);
      if (
        (!before || compare(before, candidate) < 0) &&
        (!after || compare(candidate, after) < 0) &&
        (!occupied || !occupied.has(candidate)) &&
        isPosition(candidate)
      ) {
        return candidate;
      }
    }
  }
  if (!occupied || !occupied.has(base)) return base;
  // Near max length where jitter doesn't fit, bisect inside (before, after) until unoccupied.
  let lo = before;
  let hi = after;
  let cur = base;
  for (let step = 0; step < 32; step++) {
    const left = tryPositionBetween(lo, cur);
    if (left && !occupied.has(left)) return left;
    const right = tryPositionBetween(cur, hi);
    if (right && !occupied.has(right)) return right;
    if (left) { hi = cur; cur = left; }
    else if (right) { lo = cur; cur = right; }
    else break;
  }
  throw new Error('There is no room between these items. Move a neighboring item first.');
}

function tryPositionBetween(before: string | null, after: string | null): string | null {
  try {
    const res = generateKeyBetween(before, after);
    return res.length <= 256 ? res : null;
  } catch {
    return null;
  }
}

/**
 * Compute position updates to place `desired[targetIndex]` at its desired position
 * (for both within-group reordering and cross-group insertion). In the common
 * non-colliding case, returns a single update. When neighboring items share a
 * colliding position or have an exhausted gap, expands to the minimal contiguous
 * window around `targetIndex` and re-spaces it atomically.
 */
export function spacePositionsAt(
  desired: readonly { id: string; position: string }[],
  targetIndex: number,
  occupied?: ReadonlySet<string>,
): { id: string; position: string }[] {
  const before = targetIndex > 0 ? desired[targetIndex - 1].position : null;
  const after = targetIndex < desired.length - 1 ? desired[targetIndex + 1].position : null;
  if (before === null || after === null || compare(before, after) < 0) {
    try {
      const pos = jitteredPositionBetween(before, after, occupied);
      return [{ id: desired[targetIndex].id, position: pos }];
    } catch {
      // Gap exhausted; fall through to re-space a wider window.
    }
  }
  let lo = targetIndex;
  let hi = targetIndex;
  const expandWindow = () => {
    while (true) {
      const leftBound = lo > 0 ? desired[lo - 1].position : null;
      const rightBound = hi < desired.length - 1 ? desired[hi + 1].position : null;
      let expanded = false;
      if (leftBound !== null && rightBound !== null && compare(leftBound, rightBound) >= 0) {
        if (lo > 0) { lo--; expanded = true; }
        if (hi < desired.length - 1) { hi++; expanded = true; }
      }
      if (!expanded) break;
    }
  };
  expandWindow();
  while (true) {
    const leftBound = lo > 0 ? desired[lo - 1].position : null;
    const rightBound = hi < desired.length - 1 ? desired[hi + 1].position : null;
    const count = hi - lo + 1;
    const keys = generateUnoccupiedKeysBetween(leftBound, rightBound, count, occupied);
    if (keys) {
      return keys.map((position, idx) => ({ id: desired[lo + idx].id, position }));
    }
    if (lo === 0 && hi === desired.length - 1) {
      throw new Error('There is no room between these items. Move a neighboring item first.');
    }
    if (lo > 0) lo--;
    if (hi < desired.length - 1) hi++;
    expandWindow();
  }
}

export function reorderPositions(
  ordered: readonly { id: string; position: string }[],
  from: number,
  to: number,
  occupied?: ReadonlySet<string>,
): { id: string; position: string }[] {
  const desired = [...ordered];
  const [moved] = desired.splice(from, 1);
  desired.splice(to, 0, moved);
  return spacePositionsAt(desired, to, occupied);
}

function generateUnoccupiedKeysBetween(
  leftBound: string | null,
  rightBound: string | null,
  count: number,
  occupied?: ReadonlySet<string>,
): string[] | null {
  try {
    const base = generateNKeysBetween(leftBound, rightBound, count);
    if (base.every(k => k.length <= 256 && (!occupied || !occupied.has(k)))) return base;
    if (!occupied) return null;
    // Pick strictly ascending unoccupied keys between leftBound and rightBound.
    const out: string[] = [];
    let prev = leftBound;
    for (let i = 0; i < count; i++) {
      const next = jitteredPositionBetween(prev, rightBound, occupied);
      out.push(next);
      prev = next;
    }
    return out;
  } catch {
    return null;
  }
}
