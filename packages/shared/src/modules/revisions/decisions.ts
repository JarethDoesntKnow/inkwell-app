import { type Block, type Line, type ScriptDoc, type TextRun, normalizeRuns } from '../../model.js';

/** Industry-standard revision colour sequence (WGA / studio practice). */
export const REVISION_SEQUENCE: { name: string; color: string }[] = (() => {
  const base = [
    { name: 'White', color: '#ffffff' },
    { name: 'Blue', color: '#9ec5fe' },
    { name: 'Pink', color: '#f8b4d9' },
    { name: 'Yellow', color: '#fde68a' },
    { name: 'Green', color: '#a7f3d0' },
    { name: 'Goldenrod', color: '#e8c15f' },
    { name: 'Buff', color: '#f0dcb4' },
    { name: 'Salmon', color: '#fca98d' },
    { name: 'Cherry', color: '#e06c75' },
  ];
  const out = [...base];
  for (const prefix of ['Double', 'Triple']) for (const b of base) out.push({ name: `${prefix} ${b.name}`, color: b.color });
  return out;
})();

/** Name and colour of the n-th revision (0 = White / original draft). */
export function revisionColor(n: number): { name: string; color: string } {
  return REVISION_SEQUENCE[Math.min(n, REVISION_SEQUENCE.length - 1)];
}

/** Accept all changes of a draft: inserted text becomes normal, deleted text goes away. */
export function acceptRevisions(doc: ScriptDoc, draftId?: string): ScriptDoc {
  const fix = (l: Line): Line => ({
    ...l,
    runs: normalizeRuns(l.runs.filter((r) => !(r.del && (!draftId || r.rev === draftId))).map((r) => (!draftId || r.rev === draftId ? stripRev(r) : r))),
  });
  return { ...doc, blocks: mapLines(doc.blocks, fix) };
}

/** Reject all changes of a draft: inserted text is removed, deleted text is restored. */
export function rejectRevisions(doc: ScriptDoc, draftId?: string): ScriptDoc {
  const fix = (l: Line): Line => ({
    ...l,
    runs: normalizeRuns(
      l.runs
        .filter((r) => !(r.rev && !r.del && (!draftId || r.rev === draftId)))
        .map((r) => (r.del && (!draftId || r.rev === draftId) ? stripRev({ ...r, del: undefined }) : r)),
    ),
  });
  return { ...doc, blocks: mapLines(doc.blocks, fix) };
}

function stripRev(r: TextRun): TextRun {
  const o = { ...r };
  delete o.rev;
  delete o.del;
  return o;
}

export function mapLines(blocks: Block[], fn: (l: Line) => Line): Block[] {
  return blocks.map((b) => (b.kind === 'line' ? fn(b) : { ...b, columns: b.columns.map((c) => c.map(fn)) }));
}

/**
 * Element-type history of a line across drafts: "blue:action|pink:character"
 * means Blue changed it from action, then Pink changed it from character.
 */
export function parseRevType(v: unknown): { draft: string; type: string }[] {
  if (typeof v !== 'string' || !v) return [];
  return v.split('|').map((e) => {
    const i = e.indexOf(':');
    return { draft: e.slice(0, i), type: e.slice(i + 1) };
  });
}
export const formatRevType = (es: { draft: string; type: string }[]): string | null => (es.length ? es.map((e) => `${e.draft}:${e.type}`).join('|') : null);

/**
 * Decide a line's element-type history for one draft (or all when `draft` is
 * undefined). Returns the type the line should have and the remaining history.
 */
export function decideRevType(current: string, history: unknown, mode: 'accept' | 'reject', draft?: string): { type: string; history: string | null; changes: number } {
  const es = parseRevType(history);
  if (!es.length) return { type: current, history: null, changes: 0 };
  if (!draft) return { type: mode === 'reject' ? es[0].type : current, history: null, changes: es.length };
  const i = es.findIndex((e) => e.draft === draft);
  if (i < 0) return { type: current, history: formatRevType(es), changes: 0 };
  if (mode === 'accept') return { type: current, history: formatRevType(es.filter((_, k) => k !== i)), changes: 1 };
  // reject: the last change goes back to what it was; an earlier one hands its
  // starting type to the next draft's entry
  if (i === es.length - 1) return { type: es[i].type, history: formatRevType(es.slice(0, -1)), changes: 1 };
  const rest = es.filter((_, k) => k !== i);
  rest[i] = { ...rest[i], type: es[i].type };
  return { type: current, history: formatRevType(rest), changes: 1 };
}

/**
 * A revision date ("2026-11-07") as MM/DD/YY. The date is a calendar date, not
 * a moment: it reads the same in every time zone (parsing it as a Date would
 * show the previous day west of UTC).
 */
