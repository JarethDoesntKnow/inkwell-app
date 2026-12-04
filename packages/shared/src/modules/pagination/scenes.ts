import { type ScriptDoc, characterName, lineText } from '../../model.js';
import { isLineDeleted, isSceneGone } from '../../kernel/document/printed.js';
import { parseHeading, words } from '../../kernel/document/queries.js';
import { langStrings } from '../formatting/index.js';
import { paginate, type Layout } from './engine.js';

export interface SceneInfo {
  id: string;
  index: number;
  number: string;
  heading: string;
  intExt: string;
  location: string;
  time: string;
  page: string;
  pageIndex: number;
  eighths: number;
  lengthLabel: string;
  characters: string[];
  synopsis: string;
  color: string;
  words: number;
  omitted: boolean;
  /** Cut in a revision: its heading is struck (it prints as OMITTED under locked numbers, else not at all). */
  cut: boolean;
  /** Line ids in this scene (heading included). */
  lineIds: string[];
}

export function eighthsLabel(e: number): string {
  const whole = Math.floor(e / 8);
  const rem = e % 8;
  if (!whole) return `${rem}/8`;
  return rem ? `${whole} ${rem}/8` : `${whole}`;
}

/** Absolute line position (page*L + slot) of each line's first printed line. */
function positions(layout: Layout): Map<string, number> {
  const pos = new Map<string, number>();
  layout.pages.forEach((p, pi) => {
    for (const l of p.lines) {
      if (l.synthetic && l.synthetic !== 'omitted') continue;
      const v = pi * layout.linesPerPage + l.slot;
      if (!pos.has(l.lineId)) pos.set(l.lineId, v);
      if (!pos.has(l.blockId)) pos.set(l.blockId, v);
    }
  });
  return pos;
}

export function sceneList(doc: ScriptDoc, layout: Layout = paginate(doc), roundEighths = Math.round): SceneInfo[] {
  const pos = positions(layout);
  const L = layout.linesPerPage;
  const total = (layout.pages.length - 1) * L + layout.pages[layout.pages.length - 1].used;
  const scenes: SceneInfo[] = [];
  let cur: SceneInfo | null = null;
  const lang = langStrings(doc.meta.lang);
  for (const b of doc.blocks) {
    const lines = b.kind === 'line' ? [b] : b.columns.flat();
    for (const l of lines) {
      if (b.kind === 'line' && l.type === 'scene') {
        // a heading struck in a revision still names its scene
        const heading = l.omitted ? lang.omitted : lineText(l) || lineText(l, { includeDeleted: true });
        const h = parseHeading(heading);
        const pi = layout.linePage.get(l.id) ?? 0;
        cur = {
          id: l.id,
          index: scenes.length,
          number: layout.sceneNumbers.get(l.id) || String(scenes.length + 1),
          heading,
          ...h,
          page: layout.pages[pi]?.label || '1',
          pageIndex: pi,
          eighths: 0,
          lengthLabel: '',
          characters: [],
          synopsis: '',
          color: l.color || '',
          words: 0,
          omitted: !!l.omitted,
          cut: isLineDeleted(l),
          lineIds: [l.id],
        };
        scenes.push(cur);
        continue;
      }
      if (b.kind === 'line' && l.type === 'section') {
        cur = null;
        continue;
      }
      if (!cur) continue;
      cur.lineIds.push(l.id);
      const t = lineText(l);
      if (l.type === 'character') {
        const n = characterName(t);
        if (n && !cur.characters.includes(n)) cur.characters.push(n);
      } else if (l.type === 'synopsis' && !cur.synopsis) cur.synopsis = t;
      if (l.type !== 'note' && l.type !== 'synopsis' && l.type !== 'section') cur.words += words(t);
    }
  }
  // lengths from page positions
  let end = total;
  for (let i = scenes.length - 1; i >= 0; i--) {
    const s = scenes[i];
    const start = pos.get(s.id);
    if (start == null) {
      s.lengthLabel = '0';
      continue;
    }
    s.eighths = Math.max(1, roundEighths(((end - start) / L) * 8));
    s.lengthLabel = eighthsLabel(s.eighths);
    end = start;
  }
  return scenes;
}

export const isActiveScene = (scene: Pick<SceneInfo, "omitted" | "cut">) => !isSceneGone(scene);
