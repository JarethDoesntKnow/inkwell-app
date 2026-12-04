import { type Line, type ScriptDoc, allLines, characterName, lineText } from '../../model.js';
import { isLineDeleted, isSceneGone } from '../../kernel/document/printed.js';
import { paginate, sceneList, wrapText, type Layout } from '../pagination/index.js';
import { charsFor, elementFormat, langStrings, looksLikeSceneHeading, resolveFormat } from '../formatting/index.js';

import { characterNames, words } from '../../kernel/document/queries.js';

export interface CharacterStat {
  name: string;
  speeches: number;
  words: number;
  lines: number;
  scenes: number;
  share: number;
  gender?: string;
  firstScene?: string;
}

export interface Stats {
  pages: number;
  pageLabel: string;
  minutes: number;
  eighths: number;
  words: number;
  characters: number;
  scenes: number;
  elementCounts: Record<string, number>;
  elementWords: Record<string, number>;
  dialogueWords: number;
  actionWords: number;
  dialogueShare: number;
  characterStats: CharacterStat[];
  gender: { gender: string; characters: number; words: number; share: number; speeches: number }[];
  intExt: Record<string, number>;
  times: Record<string, number>;
  sceneLengths: { number: string; heading: string; eighths: number }[];
  averageSceneEighths: number;
  longestScene?: { number: string; heading: string; eighths: number };
}

export interface CharacterMeta {
  name: string;
  gender?: string;
  age?: string;
}

export function computeStats(doc: ScriptDoc, characterMeta: CharacterMeta[] = [], layout: Layout = paginate(doc)): Stats {
  const scenes = sceneList(doc, layout);
  const elementCounts: Record<string, number> = {};
  const elementWords: Record<string, number> = {};
  const chars = new Map<string, CharacterStat>();
  let cue: string | null = null;
  let totalWords = 0;
  let sceneId = '';
  const sceneChars = new Map<string, Set<string>>();
  const visit = (l: Line, topLevel: boolean) => {
    elementCounts[l.type] = (elementCounts[l.type] || 0) + 1;
    const w = words(lineText(l));
    elementWords[l.type] = (elementWords[l.type] || 0) + w;
    if (!['note', 'synopsis', 'section'].includes(l.type)) totalWords += w;
    if (l.type === 'scene' && topLevel) {
      sceneId = l.id;
      cue = null;
    }
    if (l.type === 'character') {
      cue = characterName(lineText(l));
      if (!cue) return;
      const c = chars.get(cue) || { name: cue, speeches: 0, words: 0, lines: 0, scenes: 0, share: 0 };
      c.speeches++;
      chars.set(cue, c);
      const s = sceneChars.get(cue) || new Set();
      if (sceneId) s.add(sceneId);
      sceneChars.set(cue, s);
    } else if ((l.type === 'dialogue' || l.type === 'lyrics') && cue) {
      const c = chars.get(cue)!;
      c.words += w;
      c.lines += wrapText(lineText(l), 35).length;
    } else if (l.type !== 'parenthetical') cue = topLevel ? null : cue;
  };
  for (const b of doc.blocks) {
    if (b.kind === 'line') visit(b, true);
    else
      for (const col of b.columns) {
        cue = null;
        for (const l of col) visit(l, false);
      }
  }
  const dialogueWords = (elementWords.dialogue || 0) + (elementWords.lyrics || 0);
  const metaByName = new Map(characterMeta.map((m) => [m.name.toUpperCase(), m]));
  const characterStats = [...chars.values()]
    .map((c) => ({
      ...c,
      scenes: sceneChars.get(c.name)?.size || 0,
      share: dialogueWords ? c.words / dialogueWords : 0,
      gender: metaByName.get(c.name)?.gender,
      firstScene: scenes.find((s) => s.characters.includes(c.name))?.number,
    }))
    .sort((a, b) => b.words - a.words);
  const g = new Map<string, { gender: string; characters: number; words: number; share: number; speeches: number }>();
  for (const c of characterStats) {
    const k = c.gender || 'unspecified';
    const e = g.get(k) || { gender: k, characters: 0, words: 0, share: 0, speeches: 0 };
    e.characters++;
    e.words += c.words;
    e.speeches += c.speeches;
    g.set(k, e);
  }
  for (const e of g.values()) e.share = dialogueWords ? e.words / dialogueWords : 0;
  const intExt: Record<string, number> = {};
  const times: Record<string, number> = {};
  for (const s of scenes) {
    if (isSceneGone(s)) continue;
    intExt[s.intExt || 'OTHER'] = (intExt[s.intExt || 'OTHER'] || 0) + 1;
    times[s.time || 'UNSPECIFIED'] = (times[s.time || 'UNSPECIFIED'] || 0) + 1;
  }
  const sceneLengths = scenes.map((s) => ({ number: s.number, heading: s.heading, eighths: s.eighths }));
  const longest = [...sceneLengths].sort((a, b) => b.eighths - a.eighths)[0];
  return {
    pages: layout.pages.length,
    pageLabel: layout.pages[layout.pages.length - 1].label,
    minutes: layout.minutes,
    eighths: layout.eighths,
    words: totalWords,
    characters: chars.size,
    scenes: scenes.length,
    elementCounts,
    elementWords,
    dialogueWords,
    actionWords: elementWords.action || 0,
    dialogueShare: totalWords ? dialogueWords / totalWords : 0,
    characterStats,
    gender: [...g.values()].sort((a, b) => b.words - a.words),
    intExt,
    times,
    sceneLengths,
    averageSceneEighths: scenes.length ? sceneLengths.reduce((a, s) => a + s.eighths, 0) / scenes.length : 0,
    longestScene: longest,
  };
}

// ---------------------------------------------------------------------------
// Locations & scenes breakdown

export interface LocationInfo {
  location: string;
  intExt: string[];
  scenes: string[];
  eighths: number;
  times: Record<string, number>;
  characters: string[];
}

export function locationsBreakdown(doc: ScriptDoc, layout: Layout = paginate(doc)): LocationInfo[] {
  const map = new Map<string, LocationInfo>();
  for (const s of sceneList(doc, layout)) {
    if (isSceneGone(s)) continue;
    const key = s.location || '(unspecified)';
    const e = map.get(key) || { location: key, intExt: [], scenes: [], eighths: 0, times: {}, characters: [] };
    if (s.intExt && !e.intExt.includes(s.intExt)) e.intExt.push(s.intExt);
    e.scenes.push(s.number);
    e.eighths += s.eighths;
    if (s.time) e.times[s.time] = (e.times[s.time] || 0) + 1;
    for (const c of s.characters) if (!e.characters.includes(c)) e.characters.push(c);
    map.set(key, e);
  }
  return [...map.values()].sort((a, b) => b.eighths - a.eighths);
}

export interface Issue {
  lineId: string;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  fix?: { type?: string; text?: string };
}

function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export function checkFormat(doc: ScriptDoc): Issue[] {
  const issues: Issue[] = [];
  const blocks = doc.blocks;
  const names = characterNames(doc);
  const counts = new Map<string, number>();
  for (const l of allLines(doc)) if (l.type === 'character') counts.set(characterName(lineText(l)), (counts.get(characterName(lineText(l))) || 0) + 1);
  const lang = langStrings(doc.meta.lang);
  const sequences: Line[][] = []; let top: Line[] = [];
  const meaningful = (l: Line) => !['note', 'synopsis', 'pagebreak'].includes(l.type) && !isLineDeleted(l);
  for (const block of blocks) {
    if (block.kind === 'line') { if (meaningful(block)) top.push(block); }
    else { if (top.length) sequences.push(top); top = []; block.columns.forEach(c => sequences.push(c.filter(meaningful))); }
  }
  if (top.length) sequences.push(top);
  const contextual = sequences.flatMap(lines => lines.map((line, i) => ({ line, prev: lines[i - 1], next: lines[i + 1], tail: i === lines.length - 1 })));
  for (const { line: l, prev, next, tail } of contextual) {
    const t = lineText(l);
    if (!t.trim() && tail) continue;
    if (!t.trim() && l.type !== 'pagebreak' && !(l.type === 'scene' && l.omitted)) {
      issues.push({ lineId: l.id, severity: 'warning', code: 'empty', message: `Empty ${l.type} element.` });
      continue;
    }
    if (/ {2,}/.test(t.trim())) issues.push({ lineId: l.id, severity: 'info', code: 'double-space', message: 'Contains double spaces.', fix: { text: t.replace(/ {2,}/g, ' ') } });
    if (/\s$/.test(t) && t.trim()) issues.push({ lineId: l.id, severity: 'info', code: 'trailing-space', message: 'Trailing whitespace.', fix: { text: t.replace(/\s+$/, '') } });
    switch (l.type) {
      case 'scene': {
        if (l.omitted) break;
        if (!looksLikeSceneHeading(t) && !lang.sceneIntros.some((p) => t.toUpperCase().startsWith(p))) issues.push({ lineId: l.id, severity: 'warning', code: 'heading-prefix', message: 'Scene heading should start with INT., EXT. or INT./EXT.' });
        if (!/\s[-–—]\s/.test(t)) issues.push({ lineId: l.id, severity: 'info', code: 'heading-time', message: 'Scene heading has no time of day (e.g. " - DAY").' });
        if (next && next.type === 'scene') issues.push({ lineId: l.id, severity: 'info', code: 'empty-scene', message: 'Scene has no content.' });
        break;
      }
      case 'character': {
        if (!next || !['dialogue', 'parenthetical', 'lyrics'].includes(next.type)) issues.push({ lineId: l.id, severity: 'error', code: 'cue-without-dialogue', message: 'Character cue is not followed by dialogue.', fix: { type: 'action' } });
        const n = characterName(t);
        if ((counts.get(n) || 0) <= 2) {
          const similar = names.find((o) => o !== n && (counts.get(o) || 0) > (counts.get(n) || 0) && lev(o, n) === 1);
          if (similar) issues.push({ lineId: l.id, severity: 'warning', code: 'name-typo', message: `"${n}" looks like a misspelling of "${similar}".`, fix: { text: t.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), similar) } });
        }
        break;
      }
      case 'dialogue':
        if (!prev || !['character', 'parenthetical', 'dialogue', 'lyrics'].includes(prev.type)) issues.push({ lineId: l.id, severity: 'error', code: 'orphan-dialogue', message: 'Dialogue has no character cue before it.', fix: { type: 'action' } });
        break;
      case 'parenthetical':
        if (!prev || !['character', 'dialogue', 'lyrics'].includes(prev.type)) issues.push({ lineId: l.id, severity: 'error', code: 'orphan-parenthetical', message: 'Parenthetical outside of dialogue.' });
        if (!/^\(.*\)$/s.test(t.trim())) issues.push({ lineId: l.id, severity: 'warning', code: 'paren-brackets', message: 'Parenthetical should be wrapped in ( ).', fix: { text: `(${t.replace(/^\(|\)$/g, '')})` } });
        if (!next || !['dialogue', 'lyrics'].includes(next.type)) issues.push({ lineId: l.id, severity: 'warning', code: 'paren-last', message: 'Parenthetical should be followed by dialogue.' });
        break;
      case 'transition':
        if (!/[:.]$/.test(t.trim())) issues.push({ lineId: l.id, severity: 'info', code: 'transition-colon', message: 'Transitions usually end with "TO:" or a period.' });
        break;
      case 'action':
        if (wrapText(t, charsFor(elementFormat(resolveFormat(doc.meta), l.type).width)).length > 5) issues.push({ lineId: l.id, severity: 'info', code: 'long-action', message: 'Action paragraph longer than 5 lines; consider breaking it up.' });
        break;
    }
  }
  for (const b of blocks)
    if (b.kind === 'columns' && b.variant === 'dual') {
      b.columns.forEach((c, i) => {
        if (!c.length || c[0].type !== 'character') issues.push({ lineId: c[0]?.id || b.columns.flat()[0]?.id || b.id, severity: 'error', code: 'dual-cue', message: `Dual dialogue column ${i + 1} must start with a character cue.` });
      });
    }
  return issues;
}

// ---------------------------------------------------------------------------
// Present-progressive tense check for action lines

const E_DROP = new Set('make take come move smile close dance ride write drive leave hide shake wave give live love race chase raise slide stare glare share face place trace grace pace lose use cause pause choose breathe bathe dive arrive survive realize recognize notice notate fire hire tire wipe pipe type gripe hope rope cope scrape escape tape shape ache bake fake rake stake wake quake skate state rate gaze blaze graze amaze sense tense rinse dose pose rise compose suppose propose excuse refuse bounce pounce announce force pierce squeeze freeze sneeze tease please cease argue sue glue continue pursue hurtle juggle struggle wiggle giggle chuckle tackle crackle sparkle twinkle wrinkle huddle cuddle fiddle paddle saddle shuffle stumble tumble rumble grumble mumble crumble fumble wobble bubble nibble scribble settle startle whistle hustle bristle circle gurgle smoke poke stroke joke flake bake slice dice splice prize seize sneak'.split(' '));
const NO_DOUBLE = new Set(['l', 's', 'z', 'f']);

export function progressiveToSimple(verbIng: string, plural: boolean): string {
  const w = verbIng.toLowerCase();
  let stem = w.replace(/ing$/, '');
  if (w === 'being') return plural ? 'are' : 'is';
  if (w === 'having') return plural ? 'have' : 'has';
  if (w === 'doing') return plural ? 'do' : 'does';
  if (w === 'going') return plural ? 'go' : 'goes';
  if (/ying$/.test(w) && ['lying', 'dying', 'tying', 'vying'].includes(w)) stem = w.slice(0, -4) + 'ie';
  else if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2] && !NO_DOUBLE.has(stem[stem.length - 1]) && !/[aeiou]{2}.$/.test(stem)) stem = stem.slice(0, -1);
  else if (E_DROP.has(stem + 'e')) stem += 'e';
  if (plural) return matchCase(verbIng, stem);
  let s: string;
  if (/(s|sh|ch|x|z|o)$/.test(stem)) s = stem + 'es';
  else if (/[^aeiou]y$/.test(stem)) s = stem.slice(0, -1) + 'ies';
  else s = stem + 's';
  return matchCase(verbIng, s);
}

function matchCase(src: string, out: string): string {
  if (src === src.toUpperCase()) return out.toUpperCase();
  if (src[0] === src[0].toUpperCase()) return out[0].toUpperCase() + out.slice(1);
  return out;
}

export interface TenseIssue {
  lineId: string;
  start: number;
  end: number;
  original: string;
  suggestion: string;
}

const PROG_RE = /\b(is|are|am|isn't|aren't|was|were)\s+(\w+ly\s+)?([a-z]{3,}ing)\b/gi;
const NOT_VERBS = new Set(['thing', 'something', 'nothing', 'anything', 'everything', 'ceiling', 'evening', 'morning', 'king', 'ring', 'sing', 'wing', 'string', 'spring', 'sibling', 'building', 'during', 'interesting', 'amazing', 'boring', 'stunning', 'charming', 'missing', 'willing', 'loving', 'shocking', 'exciting', 'terrifying', 'surprising', 'disgusting', 'frightening', 'confusing', 'annoying', 'embarrassing', 'overwhelming', 'striking', 'darling', 'pudding', 'wedding', 'clothing', 'feeling', 'meeting', 'painting', 'drawing', 'setting', 'beginning', 'ending', 'opening', 'warning', 'lightning', 'bedding']);

export function checkTense(doc: ScriptDoc): TenseIssue[] {
  const out: TenseIssue[] = [];
  if (doc.meta.lang && !doc.meta.lang.startsWith('en')) return out;
  for (const l of allLines(doc)) {
    if (l.type !== 'action') continue;
    const t = lineText(l);
    PROG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = PROG_RE.exec(t))) {
      const aux = m[1].toLowerCase();
      const verb = m[3];
      if (NOT_VERBS.has(verb.toLowerCase()) || /^(gripping|fascinating|promising|demanding|challenging|unsettling|disturbing|upsetting|refreshing)$/i.test(verb)) continue;
      if (verb.toLowerCase() === 'going' && /^\s+to\b/i.test(t.slice(m.index + m[0].length))) continue;
      if (aux === 'was' || aux === 'were') {
        out.push({ lineId: l.id, start: m.index, end: m.index + m[0].length, original: m[0], suggestion: `${m[2] || ''}${progressiveToSimple(verb, aux === 'were')}`.trim() });
        continue;
      }
      const plural = aux.startsWith('are') || aux === 'am';
      const neg = aux.endsWith("n't");
      let sugg = progressiveToSimple(verb, plural);
      if (neg) sugg = `${plural ? "don't" : "doesn't"} ${progressiveToSimple(verb, true)}`;
      out.push({ lineId: l.id, start: m.index, end: m.index + m[0].length, original: m[0], suggestion: `${m[2] || ''}${sugg}`.trim() });
    }
    const re2 = /\b(begins|starts) to (\w+)\b/gi;
    while ((m = re2.exec(t))) {
      const v = m[2];
      const s = v.toLowerCase() === 'be' ? 'is' : v.toLowerCase() === 'have' ? 'has' : /(s|sh|ch|x|z|o)$/.test(v) ? v + 'es' : /[^aeiou]y$/.test(v) ? v.slice(0, -1) + 'ies' : v + 's';
      out.push({ lineId: l.id, start: m.index, end: m.index + m[0].length, original: m[0], suggestion: s });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Script-shortening suggestions

export interface ShortenSuggestion {
  lineId: string;
  kind: 'widow' | 'short-line' | 'page-tail' | 'split-speech' | 'empty';
  message: string;
  /** Characters to cut to save the lines. */
  cut: number;
  linesSaved: number;
}

export function shorteningSuggestions(doc: ScriptDoc, layout: Layout = paginate(doc)): { suggestions: ShortenSuggestion[]; linesSaved: number; pagesSaved: number } {
  const f = layout.format;
  const out: ShortenSuggestion[] = [];
  for (const l of allLines(doc)) {
    if (!['action', 'dialogue'].includes(l.type)) continue;
    const e = elementFormat(f, l.type);
    const cols = charsFor(e.width);
    const t = lineText(l);
    if (!t.trim()) {
      out.push({ lineId: l.id, kind: 'empty', message: `Empty ${l.type} element takes ${1 + e.spaceBefore} line(s).`, cut: 0, linesSaved: 1 + e.spaceBefore });
      continue;
    }
    const w = wrapText(t, cols);
    if (w.length < 2) continue;
    const last = t.slice(w[w.length - 1].start, w[w.length - 1].end);
    const wordsOnLast = last.trim().split(/\s+/).length;
    if (wordsOnLast === 1 || last.length <= 8) {
      out.push({ lineId: l.id, kind: 'widow', message: `"${last}" sits alone on the last line. Cut ${last.length + 1} characters to save a line.`, cut: last.length + 1, linesSaved: 1 });
    } else if (last.length <= Math.floor(cols * 0.2)) {
      out.push({ lineId: l.id, kind: 'short-line', message: `Last line is only ${last.length} characters. Trim ${last.length + 1} characters to save a line.`, cut: last.length + 1, linesSaved: 1 });
    }
  }
  // speeches split across pages cost two lines for (MORE)/(CONT'D)
  layout.pages.forEach((p, i) => {
    const more = p.lines.find((l) => l.synthetic === 'more');
    if (more) out.push({ lineId: more.lineId, kind: 'split-speech', message: `Speech breaks across pages ${p.label}–${layout.pages[i + 1]?.label}; tightening page ${p.label} by ${layout.linesPerPage - p.used + 2} lines removes (MORE)/(CONT'D).`, cut: 0, linesSaved: 2 });
  });
  const last = layout.pages[layout.pages.length - 1];
  if (last && last.used < layout.linesPerPage / 4 && layout.pages.length > 1) {
    const first = last.lines.find((l) => !l.synthetic);
    if (first) out.push({ lineId: first.lineId, kind: 'page-tail', message: `The last page has only ${last.used} lines; cutting ${last.used} lines earlier saves a whole page.`, cut: 0, linesSaved: last.used });
  }
  const savedByLine = new Map<string, number>();
  for (const s of out) if (s.kind !== 'page-tail') savedByLine.set(s.lineId, Math.max(savedByLine.get(s.lineId) || 0, s.linesSaved));
  const linesSaved = [...savedByLine.values()].reduce((a, n) => a + n, 0);
  return { suggestions: out, linesSaved, pagesSaved: Math.floor(linesSaved / layout.linesPerPage) };
}
