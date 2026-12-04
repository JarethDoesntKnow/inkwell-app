/**
 * Scene references shared by every pre-production module.
 *
 * Breakdowns, shots and schedule strips all point at a scene by the id of its
 * heading line, which survives edits, moves and renumbering. Each of them keeps
 * a small snapshot of the scene as it was when the production data was last
 * reviewed. Comparing that snapshot with the script as it is now tells a module
 * that its scene was edited, renumbered, omitted or deleted, so it can flag the
 * affected item instead of silently showing stale data.
 */
import { type Line, type ScriptDoc, allLines, lineText } from '../../model.js';
import type { SceneInfo } from '../pagination/index.js';

export interface SceneSnapshot {
  /** Scene number as printed (e.g. "12A"). */
  number: string;
  /** Heading text. */
  heading: string;
  /** Hash of everything in the scene below its heading. */
  hash: string;
  /** The scene was omitted or cut when the snapshot was taken. */
  omitted?: boolean;
}

export type SceneChangeKind = 'deleted' | 'omitted' | 'restored' | 'renumbered' | 'heading' | 'content';

/** cyrb53: a fast, well-distributed 53-bit string hash (not cryptographic). */
export function textHash(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * What a scene says, for change detection: every printed line below the
 * heading with its element type. Writers' notes, blank lines and text struck
 * in a revision are left out, and runs of white space count as one space, so
 * only changes a production department would care about are flagged.
 */
export function sceneContentHash(lines: Line[]): string {
  const parts: string[] = [];
  for (const l of lines) {
    if (l.type === 'note') continue;
    const t = squash(lineText(l));
    if (!t) continue;
    parts.push(`${l.type}\t${t}`);
  }
  return textHash(parts.join('\n'));
}

/** Snapshot of every scene of a script as it is now, keyed by scene id. */
export function sceneSnapshots(doc: ScriptDoc, scenes: SceneInfo[]): Map<string, SceneSnapshot> {
  const byId = new Map<string, Line>();
  for (const l of allLines(doc)) byId.set(l.id, l);
  const out = new Map<string, SceneSnapshot>();
  for (const s of scenes) {
    const body = s.lineIds.slice(1).flatMap((id) => byId.get(id) || []);
    // the heading as written, also while the scene prints as OMITTED
    const head = byId.get(s.id);
    const heading = (head && (lineText(head) || lineText(head, { includeDeleted: true }))) || s.heading;
    const snap: SceneSnapshot = { number: s.number, heading: squash(heading), hash: sceneContentHash(body) };
    if (s.omitted || s.cut) snap.omitted = true;
    out.set(s.id, snap);
  }
  return out;
}

/**
 * How a scene differs from the snapshot taken when its production data was
 * last reviewed. An empty list means it is up to date. `current` is undefined
 * when the scene no longer exists in the script.
 */
export function sceneChanges(saved: SceneSnapshot | undefined | null, current: SceneSnapshot | undefined | null): SceneChangeKind[] {
  // never reviewed: nothing to compare against, so nothing is flagged (even when gone)
  if (!saved) return [];
  if (!current) return ['deleted'];
  if (current.omitted && !saved.omitted) return ['omitted'];
  const out: SceneChangeKind[] = [];
  // back in the script after its production data was reviewed as omitted
  if (saved.omitted && !current.omitted) out.push('restored');
  if (saved.number !== current.number) out.push('renumbered');
  if (saved.heading !== current.heading) out.push('heading');
  if (saved.hash !== current.hash) out.push('content');
  return out;
}

/** One sentence for the person looking at a flagged item. */
export function describeSceneChanges(kinds: SceneChangeKind[], saved?: SceneSnapshot | null, current?: SceneSnapshot | null): string {
  if (!kinds.length) return '';
  if (kinds.includes('deleted')) return `Scene ${saved?.number || '?'} was deleted from the script.`;
  if (kinds.includes('omitted')) return `Scene ${current?.number || saved?.number || '?'} was omitted from the script.`;
  const parts: string[] = [];
  if (kinds.includes('restored')) parts.push('restored to the script after it was omitted');
  if (kinds.includes('renumbered')) parts.push(`renumbered from ${saved?.number || '?'} to ${current?.number || '?'}`);
  if (kinds.includes('heading')) parts.push(`heading changed from “${saved?.heading || ''}” to “${current?.heading || ''}”`);
  if (kinds.includes('content')) parts.push('text edited');
  return `Scene ${parts.join('; ')}.`;
}
