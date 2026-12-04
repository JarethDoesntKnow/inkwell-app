import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyRevisionDecision } from '@inkwell/shared/modules/revisions';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { replaceScriptInYdoc, ydocToScript, writeMeta, readMeta } from '@inkwell/shared/kernel';
import { seqIds, lineText, allLines } from '@inkwell/shared/kernel';

describe('Yjs document', () => {
  test('script round-trips through y-prosemirror, including overlapping tags and revisions', () => {
    const doc = parseFountain(readFileSync(join(__dirname, 'fixtures/full.fountain'), 'utf8'), { genId: seqIds() });
    const a = doc.blocks.find((b) => b.kind === 'line' && b.type === 'action')!;
    if (a.kind === 'line') a.runs = [{ text: 'Tagged ', tags: ['t1', 't2'] }, { text: 'new', rev: 'blue' }, { text: ' old', rev: 'blue', del: true }, { text: ' plain' }];
    const y = new Y.Doc();
    replaceScriptInYdoc(y, doc);
    const back = ydocToScript(y);
    expect(back.blocks).toEqual(doc.blocks);
    expect(back.meta.titlePage).toEqual(doc.meta.titlePage);
    // sync to a second replica via updates
    const y2 = new Y.Doc();
    Y.applyUpdate(y2, Y.encodeStateAsUpdate(y));
    expect(ydocToScript(y2).blocks).toEqual(doc.blocks);
    // accept
    const n = applyRevisionDecision(y2, 'accept');
    expect(n).toBe(2);
    const acc = [...allLines(ydocToScript(y2))].find((l) => l.id === a.id)!;
    expect(lineText(acc, { includeDeleted: true })).toBe('Tagged new plain');
    expect(acc.runs.some((r) => r.rev || r.del)).toBe(false);
    // reject on the original
    applyRevisionDecision(y, 'reject', 'blue');
    const rej = [...allLines(ydocToScript(y))].find((l) => l.id === a.id)!;
    expect(lineText(rej, { includeDeleted: true })).toBe('Tagged  old plain');
  });
  test('rejecting removes lines the revision added, and a later draft keeps the earlier mark', () => {
    const doc = parseFountain('INT. ONE - DAY\n\nAnn types.\n\nINT. TWO - DAY\n\nB.\n', { genId: seqIds() });
    // a scene and an action added in Blue
    doc.blocks.splice(2, 0, { kind: 'line', id: 'n1', type: 'scene', runs: [{ text: 'EXT. ADDED - NIGHT', rev: 'blue' }] }, { kind: 'line', id: 'n2', type: 'action', runs: [{ text: 'Added action.', rev: 'blue' }] });
    const y = new Y.Doc();
    replaceScriptInYdoc(y, doc);
    // the last action: " here." added in Blue, then struck in Pink
    const frag = y.getXmlFragment('prosemirror');
    const last = frag.get(frag.length - 1) as Y.XmlElement;
    const t = last.get(0) as Y.XmlText;
    t.insert(t.length, ' Blue words here.', { rev: { id: 'blue' } });
    t.format(t.length - 6, 6, { del: { rev: 'pink' } });
    applyRevisionDecision(y, 'reject', 'pink');
    const runs = (t.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]);
    const here = runs.find((d) => d.insert.includes('here.'))!;
    expect(here.attributes?.rev).toEqual({ id: 'blue' });
    expect(here.attributes?.del).toBeUndefined();
    applyRevisionDecision(y, 'reject', 'blue');
    const lines = [...allLines(ydocToScript(y))].map((l) => `${l.type}:${lineText(l)}`);
    expect(lines).toEqual(['scene:INT. ONE - DAY', 'action:Ann types.', 'scene:INT. TWO - DAY', 'action:B.']);
  });
  test('accepting an earlier draft accepts its words even where a later draft struck them', () => {
    const y = new Y.Doc();
    replaceScriptInYdoc(y, parseFountain('INT. A - DAY\n\nStart.\n', { genId: seqIds() }));
    const frag = y.getXmlFragment('prosemirror');
    const t = (frag.get(1) as Y.XmlElement).get(0) as Y.XmlText;
    t.insert(t.length, ' Blue words here.', { rev: { id: 'blue' } });
    t.format(t.length - 6, 6, { del: { rev: 'pink' } });
    expect(applyRevisionDecision(y, 'accept', 'blue')).toBe(2);
    const runs = t.toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
    expect(runs.some((d) => d.attributes?.rev)).toBe(false);
    expect(runs.find((d) => d.insert.includes('here.'))?.attributes?.del).toEqual({ rev: 'pink' });
    applyRevisionDecision(y, 'reject', 'pink');
    expect((t.toDelta() as { attributes?: unknown }[]).every((d) => !d.attributes)).toBe(true);
    expect(t.toString()).toBe('Start. Blue words here.');
  });
  test('rejecting a draft joins lines it split and removes lines it added', () => {
    const doc = parseFountain('INT. A - DAY\n\nAnn types a long line here.\n', { genId: seqIds() });
    // "Ann types" | " a long line here." split in Blue, plus an added empty line
    const a = doc.blocks[1];
    if (a.kind === 'line') a.runs = [{ text: 'Ann types' }];
    doc.blocks.push({ kind: 'line', id: 's1', type: 'action', runs: [{ text: ' a long line here.' }], revLine: 'blue:split' }, { kind: 'line', id: 'n1', type: 'action', runs: [], revLine: 'blue:added' });
    const y = new Y.Doc();
    replaceScriptInYdoc(y, doc);
    applyRevisionDecision(y, 'reject', 'blue');
    const lines = [...allLines(ydocToScript(y))].map((l) => `${l.type}:${lineText(l)}`);
    expect(lines[1]).toBe('action:Ann types a long line here.');
    expect(lines).toHaveLength(2);
  });
  test('meta map', () => {
    const y = new Y.Doc();
    writeMeta(y, { template: 'multicam', lang: 'fr' });
    expect(readMeta(y).template).toBe('multicam');
    expect(readMeta(y).lang).toBe('fr');
  });
});
