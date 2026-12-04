import { type ScriptDoc, allLines, characterName, lineText } from '../../model.js';

export function parseHeading(h: string): { intExt: string; location: string; time: string } {
  let t = h.trim().replace(/^\./, '');
  let intExt = '';
  const m = t.match(/^(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\/E\.?|INT\.?|EXT\.?|EST\.?|INNEN\/AUSSEN|INNEN|AUSSEN)\s*/i);
  if (m) {
    intExt = m[1].toUpperCase().replace(/\s+/g, '').replace(/\.$/, '');
    if (intExt.startsWith('INT') && intExt.includes('EXT')) intExt = 'INT/EXT';
    else if (intExt.startsWith('EXT') && intExt.includes('INT')) intExt = 'INT/EXT';
    else if (intExt === 'I/E') intExt = 'INT/EXT';
    else if (intExt === 'INNEN') intExt = 'INT';
    else if (intExt === 'AUSSEN') intExt = 'EXT';
    else intExt = intExt.replace(/\./g, '');
    t = t.slice(m[0].length);
  }
  let time = '';
  const parts = t.split(/\s+[-–—]\s+/);
  if (parts.length > 1) {
    time = parts.pop()!.trim();
    t = parts.join(' - ');
  }
  return { intExt, location: t.trim().toUpperCase(), time: time.toUpperCase() };
}

export function words(s: string): number {
  const m = s.match(/[\p{L}\p{N}'’-]+/gu);
  return m ? m.length : 0;
}

/** All character names that appear as cues, most frequent first. */
export function characterNames(doc: ScriptDoc): string[] {
  const counts = new Map<string, number>();
  for (const l of allLines(doc)) {
    if (l.type !== 'character') continue;
    const n = characterName(lineText(l));
    if (n) counts.set(n, (counts.get(n) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

export function locationNames(doc: ScriptDoc): string[] {
  const set = new Set<string>();
  for (const l of allLines(doc)) if (l.type === 'scene' && !l.omitted) set.add(parseHeading(lineText(l)).location);
  set.delete('');
  return [...set];
}
