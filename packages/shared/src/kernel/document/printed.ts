export interface RevisionLineLike {
  runs: readonly { del?: boolean; text: string }[];
  revLine?: string;
  omitted?: boolean;
}

export interface SceneStateLike {
  omitted?: boolean;
  cut?: boolean;
}

/**
 * True when revision tracking has removed a line: either all words are struck
 * through, or an emptied line is marked deleted (`<draft>:deleted`).
 */
export function isLineDeleted(line: RevisionLineLike): boolean {
  return !line.omitted && ((line.runs.length > 0 && line.runs.every((r) => r.del)) || !!line.revLine?.endsWith(':deleted'));
}

/**
 * True when a scene heading is absent from the active printed script
 * (omitted explicitly or deleted/cut under revision tracking).
 */
export function isSceneGone(line: RevisionLineLike | SceneStateLike): boolean {
  if ('cut' in line && typeof line.cut === 'boolean') return !!line.omitted || line.cut;
  return !!line.omitted || ('runs' in line && isLineDeleted(line));
}

/**
 * The script as printed: lines a revision removes (all words struck, or an
 * emptied line of a deleted scene) are left out, and a struck scene under
 * locked scene numbers becomes its numbered OMITTED placeholder. Used by the
 * Fountain, HTML, RTF and DOCX exporters so they match the PDF.
 */
export function printedDoc<T extends { meta: { sceneNumbers?: { locked?: boolean } }; blocks: unknown[] }>(doc: T): T {
  type L = { kind: 'line'; type: string; runs: { del?: boolean; text: string }[]; revLine?: string; omitted?: boolean };
  type C = { kind: 'columns'; columns: L[][] };
  const locked = !!doc.meta.sceneNumbers?.locked;
  const blocks: unknown[] = [];
  for (const b of doc.blocks as (L | C)[]) {
    if (b.kind === 'columns') {
      const columns = b.columns.map((col) => col.filter((l) => !isLineDeleted(l)));
      if (columns.some((c) => c.length)) blocks.push({ ...b, columns: columns.map((c, i) => (c.length ? c : b.columns[i].slice(0, 1).map((l) => ({ ...l, runs: [] })))) });
      continue;
    }
    if (!isLineDeleted(b)) blocks.push(b);
    else if (b.type === 'scene' && locked) blocks.push({ ...b, omitted: true, runs: [] });
  }
  return { ...doc, blocks };
}
