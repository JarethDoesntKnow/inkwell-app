import type { ElementType, ScriptMeta, ColumnsVariant } from '../../model.js';

import type { ElementFormat, Format, PageSetup } from '../../kernel/document/format.js';
export type { ElementFormat, Format, PageSetup } from '../../kernel/document/format.js';

export const LINES_PER_INCH = 6;
export const CHARS_PER_INCH = 10;
export const PT_PER_INCH = 72;
export const LINE_PT = 12;

export const LETTER: PageSetup = {
  pageWidth: 8.5,
  pageHeight: 11,
  marginTop: 1,
  marginBottom: 0.75,
  headerY: 0.5,
  pageNumberRight: 7.5,
  revisionMarkX: 7.75,
  sceneNumberLeftX: 0.75,
  sceneNumberRightX: 7.6,
};

export function linesPerPage(p: PageSetup): number {
  return Math.floor((p.pageHeight - p.marginTop - p.marginBottom) * LINES_PER_INCH);
}

export function charsFor(width: number): number {
  return Math.max(1, Math.floor(width * CHARS_PER_INCH + 1e-6));
}

const E = (f: ElementFormat): ElementFormat => ({ print: true, lineSpacing: 1, align: 'left', ...f });

function featureElements(): Record<string, ElementFormat> {
  const els: ElementFormat[] = [
    E({ id: 'scene', label: 'Scene Heading', marginLeft: 1.5, width: 6.0, uppercase: true, spaceBefore: 1, next: 'action', tab: 'action', shiftTab: 'transition', key: '1' }),
    E({ id: 'action', label: 'Action', marginLeft: 1.5, width: 6.0, spaceBefore: 1, next: 'action', tab: 'character', shiftTab: 'scene', key: '2' }),
    E({ id: 'character', label: 'Character', marginLeft: 3.7, width: 3.3, uppercase: true, spaceBefore: 1, next: 'dialogue', tab: 'transition', shiftTab: 'action', key: '3' }),
    E({ id: 'parenthetical', label: 'Parenthetical', marginLeft: 3.1, width: 2.4, spaceBefore: 0, next: 'dialogue', tab: 'dialogue', shiftTab: 'dialogue', key: '4' }),
    E({ id: 'dialogue', label: 'Dialogue', marginLeft: 2.5, width: 3.5, spaceBefore: 0, next: 'character', tab: 'parenthetical', shiftTab: 'character', key: '5' }),
    E({ id: 'transition', label: 'Transition', marginLeft: 5.5, width: 2.0, uppercase: true, spaceBefore: 1, align: 'right', next: 'scene', tab: 'scene', shiftTab: 'character', key: '6' }),
    E({ id: 'shot', label: 'Shot', marginLeft: 1.5, width: 6.0, uppercase: true, spaceBefore: 1, next: 'action', tab: 'action', shiftTab: 'scene', key: '7' }),
    E({ id: 'centered', label: 'Centered', marginLeft: 1.5, width: 6.0, spaceBefore: 1, align: 'center', next: 'action', tab: 'action', shiftTab: 'action' }),
    E({ id: 'lyrics', label: 'Lyrics', marginLeft: 2.5, width: 3.5, spaceBefore: 0, italic: true, next: 'lyrics', tab: 'dialogue', shiftTab: 'character' }),
    E({ id: 'note', label: 'Note', marginLeft: 1.5, width: 6.0, spaceBefore: 1, italic: true, print: false, next: 'action', tab: 'action', shiftTab: 'action', key: '8' }),
    E({ id: 'section', label: 'Act / Section', marginLeft: 1.5, width: 6.0, uppercase: true, bold: true, spaceBefore: 1, print: false, next: 'scene', tab: 'synopsis', shiftTab: 'scene', key: '9' }),
    E({ id: 'synopsis', label: 'Synopsis', marginLeft: 1.5, width: 6.0, italic: true, spaceBefore: 1, print: false, next: 'action', tab: 'action', shiftTab: 'section' }),
    E({ id: 'pagebreak', label: 'Page Break', marginLeft: 1.5, width: 6.0, spaceBefore: 0, next: 'action', tab: 'action', shiftTab: 'action' }),
    // A/V and multi-column cells
    E({ id: 'video', label: 'Video', marginLeft: 1.0, width: 3.1, uppercase: true, spaceBefore: 1, next: 'video', tab: 'audio', shiftTab: 'audio' }),
    E({ id: 'audio', label: 'Audio', marginLeft: 4.4, width: 3.1, spaceBefore: 1, next: 'audio', tab: 'video', shiftTab: 'video' }),
    E({ id: 'text', label: 'Text', marginLeft: 1.0, width: 6.5, spaceBefore: 1, next: 'text', tab: 'text', shiftTab: 'text' }),
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const FEATURE_ORDER: ElementType[] = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'centered', 'lyrics', 'note', 'section', 'synopsis', 'pagebreak'];

function feature(): Format {
  return {
    id: 'feature',
    name: 'Feature Screenplay',
    description: 'Industry-standard US Letter feature film format.',
    page: { ...LETTER },
    elements: featureElements(),
    order: [...FEATURE_ORDER],
    autoContd: true,
    moreContd: true,
    sceneNumberSide: 'both',
    firstPageNumber: false,
  };
}

function multicam(): Format {
  const f = feature();
  f.id = 'multicam';
  f.name = 'TV Multi-Camera Sitcom';
  f.description = 'Uppercase action, double-spaced dialogue, scenes on new pages.';
  const e = f.elements;
  e.scene = { ...e.scene, underline: true, pageBreakBefore: true, spaceBefore: 1 };
  e.action = { ...e.action, uppercase: true };
  e.dialogue = { ...e.dialogue, lineSpacing: 2, marginLeft: 2.5, width: 3.5 };
  e.parenthetical = { ...e.parenthetical, lineSpacing: 1 };
  e.transition = { ...e.transition, underline: true };
  e.section = { ...e.section, print: true, align: 'center', underline: true, pageBreakBefore: true, marginLeft: 1.5, width: 6.0 };
  f.sceneNumberSide = 'right';
  return f;
}

function singlecam(): Format {
  const f = feature();
  f.id = 'singlecam';
  f.name = 'TV Single-Camera';
  f.description = 'One-hour / single-camera format with printed act breaks.';
  f.elements.section = { ...f.elements.section, print: true, align: 'center', underline: true, pageBreakBefore: true };
  return f;
}

function stageplay(): Format {
  const f = feature();
  f.id = 'stageplay';
  f.name = 'Stage Play';
  f.description = 'Centered character names, full-width dialogue, indented stage directions.';
  const e = f.elements;
  e.scene = { ...e.scene, align: 'center', underline: true, marginLeft: 1.5, width: 6.0, label: 'Scene' };
  e.action = { ...e.action, label: 'Stage Direction', marginLeft: 3.5, width: 4.0, italic: true, prefix: '(', suffix: ')' };
  e.character = { ...e.character, marginLeft: 1.5, width: 6.0, align: 'center', spaceBefore: 1 };
  e.dialogue = { ...e.dialogue, marginLeft: 1.5, width: 6.0 };
  e.parenthetical = { ...e.parenthetical, marginLeft: 3.0, width: 3.0, italic: true };
  e.transition = { ...e.transition };
  e.section = { ...e.section, print: true, align: 'center', bold: true, pageBreakBefore: true, label: 'Act' };
  f.sceneNumberSide = 'none';
  f.autoContd = false;
  return f;
}

function av(): Format {
  const f = feature();
  f.id = 'av';
  f.name = 'A/V Two-Column';
  f.description = 'Video and audio columns side by side for commercials and documentaries.';
  f.columns = 'av';
  f.order = ['scene', 'video', 'audio', 'character', 'parenthetical', 'dialogue', 'shot', 'note', 'section', 'pagebreak'];
  f.sceneNumberSide = 'left';
  f.autoContd = false;
  return f;
}

function multicolumn(): Format {
  const f = feature();
  f.id = 'multicolumn';
  f.name = 'Multi-Column Document';
  f.description = 'Free-form text in two or more columns (comics, games, interviews).';
  f.columns = 'multi';
  f.order = ['scene', 'text', 'action', 'character', 'dialogue', 'note', 'section', 'pagebreak'];
  f.sceneNumberSide = 'none';
  f.autoContd = false;
  return f;
}

export const TEMPLATES: Record<string, () => Format> = { feature, multicam, singlecam, stageplay, av, multicolumn };

export const TEMPLATE_LIST = Object.values(TEMPLATES).map((t) => {
  const f = t();
  return { id: f.id, name: f.name, description: f.description };
});

/** Resolve a document's effective format: template + overrides + custom line types. */
export function resolveFormat(meta: Partial<ScriptMeta> | undefined): Format {
  // own keys only: a template or type named like an Object.prototype member is unknown
  const t = meta?.template || 'feature';
  const make = Object.hasOwn(TEMPLATES, t) ? TEMPLATES[t] : feature;
  const f = make();
  f.order = [...f.order];
  for (const c of meta?.customTypes || []) {
    f.elements[c.id] = E({ ...c, custom: true });
    if (!f.order.includes(c.id)) f.order.push(c.id);
  }
  for (const [k, o] of Object.entries(meta?.formatOverrides || {})) {
    if (Object.hasOwn(f.elements, k)) f.elements[k] = { ...f.elements[k], ...o, id: k };
  }
  return f;
}

export function elementFormat(f: Format, type: ElementType): ElementFormat {
  return (Object.hasOwn(f.elements, type) ? f.elements[type] : undefined) || f.elements.action;
}

/** Column boxes (x, width in inches) for a columns block. */
export function columnBoxes(variant: ColumnsVariant, count: number): { x: number; w: number }[] {
  if (variant === 'dual') return [{ x: 1.5, w: 3.0 }, { x: 4.6, w: 2.9 }];
  if (variant === 'av') return [{ x: 1.0, w: 3.1 }, { x: 4.4, w: 3.1 }];
  const left = 1.0;
  const total = 6.5;
  const gap = 0.3;
  const n = Math.max(1, count);
  const w = (total - gap * (n - 1)) / n;
  return Array.from({ length: n }, (_, i) => ({ x: left + i * (w + gap), w }));
}

/** Geometry of an element placed inside a column box. */
export function columnElementGeometry(variant: ColumnsVariant, type: ElementType, box: { x: number; w: number }): { x: number; w: number; align?: 'left' | 'center' | 'right' } {
  if (variant === 'dual') {
    if (type === 'character') return { x: box.x + 0.9, w: box.w - 0.9 };
    if (type === 'parenthetical') return { x: box.x + 0.4, w: Math.min(2.0, box.w - 0.4) };
    return { x: box.x, w: box.w - 0.2 };
  }
  if (variant === 'av') {
    if (type === 'character') return { x: box.x, w: box.w };
    if (type === 'parenthetical') return { x: box.x + 0.3, w: box.w - 0.6 };
    if (type === 'dialogue') return { x: box.x + 0.2, w: box.w - 0.2 };
  }
  return { x: box.x, w: box.w };
}

// ---------------------------------------------------------------------------
// Localisation of the few strings the format prints, plus autocomplete words.

export interface LangStrings {
  contd: string;
  more: string;
  omitted: string;
  sceneIntros: string[];
  times: string[];
  transitions: string[];
  continued: string;
}

export const LANGS: Record<string, LangStrings & { name: string }> = {
  en: { name: 'English', contd: "CONT'D", more: 'MORE', omitted: 'OMITTED', continued: 'CONTINUED', sceneIntros: ['INT.', 'EXT.', 'INT./EXT.', 'EXT./INT.', 'I/E.', 'EST.'], times: ['DAY', 'NIGHT', 'MORNING', 'AFTERNOON', 'EVENING', 'DUSK', 'DAWN', 'LATER', 'CONTINUOUS', 'MOMENTS LATER', 'SAME TIME'], transitions: ['CUT TO:', 'FADE OUT.', 'FADE IN:', 'DISSOLVE TO:', 'SMASH CUT TO:', 'MATCH CUT TO:', 'JUMP CUT TO:', 'FADE TO BLACK.', 'CUT TO BLACK.', 'INTERCUT WITH:'] },
  es: { name: 'Español', contd: 'CONT.', more: 'SIGUE', omitted: 'OMITIDA', continued: 'CONTINÚA', sceneIntros: ['INT.', 'EXT.', 'INT./EXT.'], times: ['DÍA', 'NOCHE', 'MAÑANA', 'TARDE', 'ATARDECER', 'AMANECER', 'CONTINUO', 'MÁS TARDE'], transitions: ['CORTE A:', 'FUNDIDO A NEGRO.', 'FUNDIDO DE ENTRADA:', 'DISOLVENCIA A:'] },
  fr: { name: 'Français', contd: 'SUITE', more: 'À SUIVRE', omitted: 'OMISE', continued: 'SUITE', sceneIntros: ['INT.', 'EXT.', 'INT./EXT.'], times: ['JOUR', 'NUIT', 'MATIN', 'APRÈS-MIDI', 'SOIR', 'CRÉPUSCULE', 'AUBE', 'PLUS TARD', 'CONTINU'], transitions: ['COUPE À :', 'FONDU AU NOIR.', 'OUVERTURE EN FONDU :', 'FONDU ENCHAÎNÉ :'] },
  de: { name: 'Deutsch', contd: 'FORTS.', more: 'WEITER', omitted: 'ENTFÄLLT', continued: 'FORTSETZUNG', sceneIntros: ['INNEN', 'AUSSEN', 'INNEN/AUSSEN', 'INT.', 'EXT.'], times: ['TAG', 'NACHT', 'MORGEN', 'NACHMITTAG', 'ABEND', 'DÄMMERUNG', 'SPÄTER', 'DURCHGEHEND'], transitions: ['SCHNITT:', 'ABBLENDE.', 'AUFBLENDE:', 'ÜBERBLENDE:'] },
  it: { name: 'Italiano', contd: 'CONT.', more: 'SEGUE', omitted: 'OMESSA', continued: 'CONTINUA', sceneIntros: ['INT.', 'EST.', 'INT./EST.'], times: ['GIORNO', 'NOTTE', 'MATTINA', 'POMERIGGIO', 'SERA', 'ALBA', 'TRAMONTO', 'PIÙ TARDI'], transitions: ['STACCO SU:', 'DISSOLVENZA IN NERO.', 'DISSOLVENZA SU:'] },
  pt: { name: 'Português', contd: 'CONT.', more: 'MAIS', omitted: 'OMITIDA', continued: 'CONTINUA', sceneIntros: ['INT.', 'EXT.', 'INT./EXT.'], times: ['DIA', 'NOITE', 'MANHÃ', 'TARDE', 'ENTARDECER', 'AMANHECER', 'CONTÍNUO', 'MAIS TARDE'], transitions: ['CORTA PARA:', 'FADE OUT.', 'FADE IN:', 'FUSÃO PARA:'] },
};

export function langStrings(lang?: string): LangStrings {
  const k = (lang || 'en').slice(0, 2).toLowerCase();
  return LANGS[k] || LANGS.en;
}

/** Heuristic scene-heading detection used by importers and the smart-type feature. */
export function looksLikeSceneHeading(text: string): boolean {
  return /^(\.(?!\.)|(INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E|INNEN|AUSSEN)[\s.])/i.test(text.trim());
}

export function looksLikeTransition(text: string): boolean {
  const t = text.trim();
  return /^[A-Z0-9 .'’-]+ TO:$/.test(t) || /^(FADE (OUT|IN|TO BLACK)|CUT TO BLACK)[.:]?$/.test(t) || /^>\s*[^<]*$/.test(t);
}

/** Apply each element's uppercase setting to the stored text (for exporters that store text, not styles). */
export function withFormatCase<T extends { meta: ScriptMeta; blocks: import('../../model.js').Block[] }>(doc: T): T {
  const f = resolveFormat(doc.meta);
  const up = (l: import('../../model.js').Line): import('../../model.js').Line => (elementFormat(f, l.type).uppercase && elementFormat(f, l.type).print !== false ? { ...l, runs: l.runs.map((r) => ({ ...r, text: r.text.toUpperCase() })) } : l);
  return { ...doc, blocks: doc.blocks.map((b) => (b.kind === 'line' ? up(b) : { ...b, columns: b.columns.map((c) => c.map(up)) })) };
}
