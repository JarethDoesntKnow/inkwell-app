import { newId, type Block, type Line, type TextRun } from '../../model.js';
import type { ElementFormat } from '../../kernel/document/format.js';
import { looksLikeSceneHeading } from './format.js';

// ---------------------------------------------------------------------------
// Layout classifier: turns positioned text lines (from PDF, DOCX, RTF or
// fixed-width text) into screenplay elements by their indentation.

export interface LayoutLine {
  /** Left indent in inches from the page edge (or relative; the classifier normalises). */
  x: number;
  text: string;
  /** Vertical gap before this line, in lines (blank lines). */
  gapBefore: number;
  /** Explicit alignment hint. */
  align?: 'left' | 'center' | 'right';
  pageBreak?: boolean;
  /** Paragraph style name if the source has one (e.g. DOCX). */
  style?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Column group from app-generated files: "variant:groupId:columnIndex:columnCount". */
  group?: string;
  /** Right edge of the text in inches, when known (PDF import), for detecting centred lines. */
  xEnd?: number;
}

const STYLE_TYPES: Record<string, string> = {
  'scene heading': 'scene',
  scene: 'scene',
  action: 'action',
  character: 'character',
  parenthetical: 'parenthetical',
  dialogue: 'dialogue',
  transition: 'transition',
  shot: 'shot',
  centered: 'centered',
  lyrics: 'lyrics',
  note: 'note',
  synopsis: 'synopsis',
  'act / section': 'section',
  section: 'section',
};

export interface ClassifyOptions {
  genId?: () => string;
  /** Collects custom line types created from unknown paragraph style names. */
  customTypes?: ElementFormat[];
  /** Known action margin (inches); otherwise measured from the lines. */
  base?: number;
}

/**
 * The action margin is where scene headings sit. Without headings, it is the
 * left-most indent that carries a real share of the text (dialogue-heavy
 * scripts have more text at the dialogue margin than at the action margin).
 */
export function actionMargin(lines: LayoutLine[]): number {
  const round = (x: number) => Math.round(x * 10) / 10;
  const headingX = lines.filter((l) => looksLikeSceneHeading(l.text.trim()) && l.text.trim() === l.text.trim().toUpperCase()).map((l) => round(l.x));
  let base = 1.5;
  if (headingX.length) {
    const counts = new Map<number, number>();
    for (const x of headingX) counts.set(x, (counts.get(x) || 0) + 1);
    base = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  } else {
    const hist = new Map<number, number>();
    let total = 0;
    for (const l of lines) {
      const n = l.text.trim().length;
      if (n < 20) continue;
      hist.set(round(l.x), (hist.get(round(l.x)) || 0) + n);
      total += n;
    }
    const candidates = [...hist.entries()].filter(([, v]) => v >= total * 0.1).map(([k]) => k);
    if (candidates.length) base = Math.min(...candidates);
  }
  return base;
}

export function classifyLayout(lines: LayoutLine[], opts: ClassifyOptions = {}): Block[] {
  const gen = opts.genId || (() => newId());
  const base = opts.base ?? actionMargin(lines);
  const shift = 1.5 - base;

  const blocks: Line[] = [];
  let prev: Line | null = null;
  let prevType = '';
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const t = raw.text.replace(/\s+$/, '');
    const trimmed = t.trim();
    if (raw.pageBreak && prev) {
      prev = null;
    }
    if (!trimmed) continue;
    // drop page numbers / CONTINUED / (MORE) artefacts
    if (/^\d+[A-Z]?\.$/.test(trimmed) || /^\(MORE\)$|^\(CONTINUED\)$|^CONTINUED:?(\s*\(\d+\))?$/.test(trimmed)) continue;
    const x = raw.x + shift;
    let type: string;
    let styled = raw.style ? STYLE_TYPES[raw.style.toLowerCase()] : undefined;
    if (!styled && raw.style && opts.customTypes && !/^(normal|default|body text|title)$/i.test(raw.style)) {
      const id = raw.style.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom';
      if (!opts.customTypes.some((c) => c.id === id))
        opts.customTypes.push({ id, label: raw.style, marginLeft: Math.round((raw.x + shift) * 10) / 10, width: 6, spaceBefore: 1, uppercase: raw.text === raw.text.toUpperCase() && /[A-Z]/.test(raw.text), custom: true });
      styled = id;
    }
    const upper = trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
    // a line whose middle sits on the page's centre and that is not at a cue indent
    const mid = raw.xEnd != null ? (x + raw.xEnd + shift) / 2 : null;
    let centredByGeometry = mid != null && Math.abs(mid - 4.5) < 0.08 && x > 1.7 && x < 4.8;
    if (centredByGeometry && Math.abs(x - 3.7) <= 0.15) {
      // at the cue indent: a cue has its speech directly underneath
      const next = lines.slice(li + 1).find((l) => l.text.trim() && !l.pageBreak);
      centredByGeometry = !next || next.gapBefore > 0 || next.x + shift >= 3.4 || next.x + shift < 2.1;
    }
    if (styled) type = styled;
    else if (raw.align === 'center' && !upper) type = 'centered';
    else if (centredByGeometry) type = 'centered';
    else if (looksLikeSceneHeading(trimmed) && x < 2.2) type = 'scene';
    else if (x >= 4.8 || (raw.align === 'right' && upper)) type = upper ? 'transition' : 'action';
    else if (x >= 3.4 && upper && trimmed.length < 40) type = 'character';
    else if (x >= 2.8 && trimmed.startsWith('(')) type = 'parenthetical';
    else if (x >= 2.1 && x < 3.4 && raw.italic && !trimmed.startsWith('(') && ['character', 'lyrics', 'parenthetical', 'dialogue'].includes(prevType)) type = 'lyrics';
    else if (x >= 2.1 && x < 3.4) type = prevType === 'parenthetical' && !trimmed.startsWith('(') ? 'dialogue' : trimmed.startsWith('(') && prevType !== 'dialogue' ? 'parenthetical' : 'dialogue';
    else if (raw.align === 'center') type = 'centered';
    else type = upper && raw.gapBefore > 0 && trimmed.length < 60 && /^(ANGLE|CLOSE|WIDE|POV|INSERT|BACK TO|ON )/.test(trimmed) ? 'shot' : 'action';
    if (type === 'character') {
      // strip scene numbers printed in the margins and CONT'D
      // (left as-is: CONT'D is recomputed automatically)
    }
    let text = trimmed;
    let sceneNumber: string | undefined;
    if (type === 'scene') {
      const m = text.match(/^(\d+[A-Z]*)\s+(.*?)\s+\1$/) || text.match(/^(\d+[A-Z]*)\s+(.*)$/);
      if (m) {
        sceneNumber = m[1];
        text = m[2];
      }
      text = text.replace(/\s+\d+[A-Z]*\s*$/, '');
    }
    if (type === 'character') text = text.replace(/\s*\(CONT'D\)\s*$/i, '');
    const continues = prev && raw.gapBefore === 0 && prevType === type && (type === 'action' || type === 'dialogue' || type === 'parenthetical' || type === 'centered');
    if (continues && prev) {
      const r = prev.runs[prev.runs.length - 1];
      r.text += (type === 'action' ? ' ' : ' ') + text;
      continue;
    }
    const run: TextRun = { text };
    if (raw.bold) run.bold = true;
    if (raw.italic && type !== 'lyrics') run.italic = true;
    if (raw.underline) run.underline = true;
    const line: Line = { kind: 'line', id: gen(), type, runs: [run] };
    if (sceneNumber) line.sceneNumber = sceneNumber;
    blocks.push(line);
    prev = line;
    prevType = type;
  }
  return blocks;
}
