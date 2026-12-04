/**
 * Forwards left by renaming an element, so that things made under an old name
 * (by someone who had not seen the rename yet, maybe offline) land on the
 * element under its current name.
 *
 * Every rename is stored as its own entry `<from>\u0001<to>` (value: the new
 * name and category), so nothing is overwritten when people rename at the
 * same time. Everyone works out the same answer from the same entries:
 * - a name renamed to several names at once forwards to the one whose key
 *   sorts first; the others, and anything they were renamed to later, forward
 *   to it too (every name is resolved from where its renames started);
 * - forwards are followed to the end, however long the chain;
 * - a name that is live again (renamed back to, or knowingly made anew) has
 *   its outgoing entries removed, so nothing loops.
 *
 * The project keeps these entries in its `elementAliases` map; each script
 * keeps the same entries in its meta under `alias:<from>\u0001<to>`, so its
 * tags can be resolved from the script alone.
 */
import type * as Y from 'yjs';
import { elementKey } from './breakdown.js';

/** `alias:<element key>` -> { name, category }: the element was renamed (see renameElement). */
export const ALIAS_KEY = 'alias:';
export const ALIAS_SEP = '\u0001';
export const aliasEntryKey = (from: string, to: string) => `${from}${ALIAS_SEP}${to}`;

export interface Resolved {
  key: string;
  name: string;
}

type Entry = { to: string; name: string };

/** Build a resolver from forward entries (`[key, value]`, key without any prefix). */
export function aliasResolver(entries: Iterable<[string, unknown]>): (key: string) => Resolved | null {
  const out = new Map<string, Entry[]>();
  const into = new Map<string, string[]>();
  let n = 0;
  for (const [k, v] of entries) {
    if (!v || typeof v !== 'object') continue;
    const { name, category } = v as { name?: unknown; category?: unknown };
    if (typeof name !== 'string' || typeof category !== 'string' || !name) continue;
    const i = k.indexOf(ALIAS_SEP);
    // older single-entry form: the key is the old name, the value the new one
    const from = i < 0 ? k : k.slice(0, i);
    const to = i < 0 ? elementKey(category, name) : k.slice(i + 1);
    if (!from || !to || from === to) continue;
    out.set(from, [...(out.get(from) || []), { to, name }]);
    into.set(to, [...(into.get(to) || []), from]);
    n++;
  }
  if (!n) return () => null;
  const winner = (from: string): Entry | undefined => (out.get(from) || []).reduce<Entry | undefined>((w, e) => (!w || e.to < w.to ? e : w), undefined);
  // where a name's renames started: walk back through what it was renamed from
  const root = (key: string) => {
    let cur = key;
    const seen = new Set([key]);
    for (;;) {
      const from = [...(into.get(cur) || [])].sort().find((f) => !seen.has(f));
      if (!from) return cur;
      seen.add(from);
      cur = from;
    }
  };
  // then forward along the winning rename at each step, to the end of the chain
  const forward = (start: string): Entry | null => {
    let cur = start;
    let last: Entry | null = null;
    const seen = new Set([start]);
    for (let w = winner(cur); w && !seen.has(w.to); w = winner(cur)) {
      seen.add(w.to);
      last = w;
      cur = w.to;
    }
    return last;
  };
  const memo = new Map<string, Resolved | null>();
  return (key: string) => {
    if (memo.has(key)) return memo.get(key)!;
    // everything that grew out of one name (even a rename that lost to another made at the same time) ends at the same element
    const end = forward(root(key));
    const result = end && end.to !== key ? { key: end.to, name: end.name } : null;
    memo.set(key, result);
    return result;
  };
}

/** The resolver for a project's forwards. */
export function projectAliases(project: Y.Doc): (key: string) => Resolved | null {
  const m = project.getMap<unknown>('elementAliases');
  return aliasResolver(m.entries() as Iterable<[string, unknown]>);
}

/** Record a rename in a map of forwards (`prefix` '' for the project, 'alias:' for script meta). */
export function addForward(map: Y.Map<unknown>, prefix: string, from: string, to: { key: string; name: string; category: string }) {
  // the new name is live: it must not forward anywhere
  dropForwards(map, prefix, to.key);
  map.set(prefix + aliasEntryKey(from, to.key), { name: to.name, category: to.category });
}

/** Remove the forwards out of `key` (it is a live name again). */
export function dropForwards(map: Y.Map<unknown>, prefix: string, key: string) {
  const start = prefix + key + ALIAS_SEP;
  for (const k of [...map.keys()]) if (k.startsWith(start) || k === prefix + key) map.delete(k);
}
