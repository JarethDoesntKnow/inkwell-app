import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { writeFdx, parseFdx, exportText, importFile } from '@inkwell/shared/modules/transfer';
import { collectProduction, withProduction, takeProduction, restoreProduction, setSceneNotes, setSceneSnapshot, readSceneRecords, addManualItem, removeManualItem, createElement, elementRecordsById, remapBreakdownDocs, patchElement, removeElement } from '@inkwell/shared/modules/breakdown';
import { type ScriptDoc } from '@inkwell/shared/kernel';

const enc = new TextEncoder();
const scenes = (s: ScriptDoc) => s.blocks.filter((b: any) => b.type === 'scene').map((b: any) => b.id as string);
const reimport = (project: Y.Doc, docId: string, file: string, name: string) => {
  const s = importFile(name, enc.encode(file));
  restoreProduction(project, docId, s, takeProduction(s));
  return s;
};
function setup() {
  const project = new Y.Doc();
  const script = parseFountain('INT. ROOM - DAY\n\nAction.\n\nEXT. YARD - NIGHT\n\nRain.');
  const [s1] = scenes(script);
  const lamp = createElement(project, 'props', 'Lamp');
  addManualItem(project, 'script', s1, { category: 'props', name: 'Lamp', elementId: lamp });
  setSceneNotes(project, 'script', s1, 'FILE NOTE');
  setSceneSnapshot(project, 'script', s1, { number: '1', heading: 'INT. ROOM - DAY', hash: 'h' });
  const saved = withProduction(script, collectProduction(project, 'script', script));
  return { project, script, lamp, json: exportText(saved, 'json'), fdx: writeFdx(saved) };
}

// B55/B73: an item removed after the first import, notes cleared and a review cleared after it, are edits the
// target made; re-importing the same file must leave the sheet as the person left it
for (const kind of ['json', 'fdx'] as const) {
  test(`QA22a ${kind} re-import does not bring back an item removed since the first import`, () => {
    const { project, json, fdx, lamp } = setup();
    const file = kind === 'json' ? json : fdx, name = `a.${kind}`;
    let s = reimport(project, 'script', file, name);
    removeManualItem(project, 'script', scenes(s)[0], lamp);
    expect(readSceneRecords(project, 'script')[scenes(s)[0]]?.items ?? []).toEqual([]);
    s = reimport(project, 'script', file, name);
    expect((readSceneRecords(project, 'script')[scenes(s)[0]]?.items ?? []).map((i) => i.name)).toEqual([]);
  });
  test(`QA22a ${kind} re-import does not refill notes cleared since the first import`, () => {
    const { project, json, fdx } = setup();
    const file = kind === 'json' ? json : fdx, name = `a.${kind}`;
    let s = reimport(project, 'script', file, name);
    setSceneNotes(project, 'script', scenes(s)[0], '');
    s = reimport(project, 'script', file, name);
    expect(readSceneRecords(project, 'script')[scenes(s)[0]]?.notes ?? '').toBe('');
  });
}

for (const kind of ['json', 'fdx'] as const) {
  test(`QA22a ${kind} re-import does not restore a review cleared since the first import`, () => {
    const { project, json, fdx } = setup();
    const file = kind === 'json' ? json : fdx, name = `a.${kind}`;
    let s = reimport(project, 'script', file, name);
    setSceneSnapshot(project, 'script', scenes(s)[0], null);
    s = reimport(project, 'script', file, name);
    expect(readSceneRecords(project, 'script')[scenes(s)[0]]?.snapshot).toBeUndefined();
  });
}

// B4/B73: importing script one's export into script two leaves script one's sheets alone
test('QA22a importing one script\'s JSON into another script of the project leaves the first script\'s sheets', () => {
  const { project, script, json } = setup();
  const before = JSON.stringify(readSceneRecords(project, 'script'));
  const other = parseFountain('INT. OFFICE - DAY\n\nPapers.');
  setSceneNotes(project, 'two', scenes(other)[0], 'TWO NOTE');
  reimport(project, 'two', json, 'a.json');
  reimport(project, 'two', json, 'a.json');
  expect(JSON.stringify(readSceneRecords(project, 'script'))).toBe(before);
  expect(readSceneRecords(project, 'two')[scenes(other)[0]]?.notes).toBe('TWO NOTE');
  expect(readSceneRecords(project, 'two')[scenes(script)[0]]?.notes).toBe('FILE NOTE');
});

// B73/B41: duplicate the project (remap), then re-import the original's FDX into the copy, twice
test('QA22a FDX re-import into a duplicated script keeps one sheet per scene with the copy\'s edits', () => {
  const { project, fdx } = setup();
  let s = reimport(project, 'script', fdx, 'a.fdx');
  remapBreakdownDocs(project, new Map([['script', 'copy']]));
  setSceneNotes(project, 'copy', scenes(s)[0], 'COPY EDIT');
  s = reimport(project, 'copy', fdx, 'a.fdx');
  s = reimport(project, 'copy', fdx, 'a.fdx');
  const recs = readSceneRecords(project, 'copy');
  expect(recs[scenes(s)[0]]?.notes).toBe('COPY EDIT');
  expect(Object.keys(recs).filter((k) => !scenes(s).includes(k))).toEqual([]);
  expect(readSceneRecords(project, 'script')).toEqual({});
});

// B39/B2: a rename after export, then re-import of the old file: the element keeps its new name and record
test('QA22a re-import after a rename keeps the new name, its fields, and points the file\'s tags at it', () => {
  const { project, lamp, script } = setup();
  const tagged: ScriptDoc = JSON.parse(JSON.stringify(script));
  tagged.meta.tags = [{ id: 't1', name: 'Lamp', category: 'props', color: '', element: true, elementId: lamp } as any];
  const json = exportText(withProduction(tagged, collectProduction(project, 'script', tagged)), 'json');
  patchElement(project, lamp, { name: 'Lamp', category: 'props' }, { name: 'Brass lamp', notes: 'NEW NOTES' });
  const s = reimport(project, 'script', json, 'a.json');
  const recs = Object.values(elementRecordsById(project));
  expect(recs.map((r) => r.name)).toEqual(['Brass lamp']);
  expect(recs[0].notes).toBe('NEW NOTES');
  expect(s.meta.tags?.[0]).toMatchObject({ elementId: lamp, name: 'Brass lamp' });
});

// B44/B40: delete the element after export, create a new one with its name; re-import puts the file's
// items on a re-created element, never on the new same-name one
test('QA22a re-import after delete and name reuse keeps the replacement element untouched', () => {
  const { project, lamp, json } = setup();
  removeElement(project, lamp);
  const fresh = createElement(project, 'props', 'Lamp');
  patchElement(project, fresh, { name: 'Lamp', category: 'props' }, { notes: 'REPLACEMENT' });
  const s = reimport(project, 'script', json, 'a.json');
  const items = readSceneRecords(project, 'script')[scenes(s)[0]]?.items ?? [];
  console.log('QA22a items', JSON.stringify(items), 'fresh', fresh, 'lamp', lamp, JSON.stringify(Object.values(elementRecordsById(project))));
  // the sheet's own item still names the deleted identity; the file's item lands on a re-created element
  expect(items.some((i) => i.elementId === fresh)).toBe(false);
  expect(items.some((i) => i.elementId === lamp)).toBe(true);
  expect(elementRecordsById(project)[fresh]?.notes).toBe('REPLACEMENT');
});

// builder: a restored element whose name was reused is told apart by a number, never by its raw identity
test('QA22a a restored element whose name is taken reads as "Lamp (2)"', () => {
  const { project, lamp, json } = setup();
  removeElement(project, lamp);
  createElement(project, 'props', 'Lamp');
  reimport(project, 'script', json, 'a.json');
  const names = Object.values(elementRecordsById(project)).map((r) => r.name).sort();
  expect(names).toEqual(['Lamp', 'Lamp (2)']);
});
