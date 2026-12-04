import { test, expect } from 'vitest';
import * as Y from 'yjs';
import { addManualItem, readSceneRecords, setSceneNotes, moveSceneRecord, sceneChanges, MAX_NOTE, computeBreakdown } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';

test('QA restoring a reviewed omitted scene flags production data for review', () => {
  const saved = { number: '1', heading: 'INT. ROOM - DAY', hash: 'same', omitted: true };
  expect(sceneChanges(saved, { ...saved, omitted: false })).not.toEqual([]);
});

test('QA moving deleted-sheet notes must preserve both notes without silent loss', () => {
  const y = new Y.Doc();
  setSceneNotes(y, 'd', 'old', 'SOURCE-NOTE');
  setSceneNotes(y, 'd', 'target', 'T'.repeat(MAX_NOTE));
  moveSceneRecord(y, 'd', 'old', 'target');
  const records = readSceneRecords(y, 'd');
  // Either retain the source sheet or move its complete note to the target.
  expect((records.old?.notes || '') + records.target.notes).toContain('SOURCE-NOTE');
});

test('QA scripts with matching scene ids do not share manual elements', () => {
  const y = new Y.Doc();
  addManualItem(y, 'draft-a', 'scene', { category: 'props', name: 'Lamp' });
  addManualItem(y, 'draft-b', 'scene', { category: 'vehicles', name: 'Taxi' });
  expect(readSceneRecords(y, 'draft-a').scene.items.map(x => x.name)).toEqual(['Lamp']);
  expect(readSceneRecords(y, 'draft-b').scene.items.map(x => x.name)).toEqual(['Taxi']);
});

test('QA offline additions converge after reconnect without crossing script boundaries', () => {
  const a = new Y.Doc(), b = new Y.Doc();
  addManualItem(a, 'a', 'scene', { category: 'props', name: 'Lamp' });
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  addManualItem(a, 'a', 'scene', { category: 'wardrobe', name: 'Coat' });
  addManualItem(b, 'a', 'scene', { category: 'vehicles', name: 'Taxi' });
  addManualItem(b, 'b', 'scene', { category: 'props', name: 'Book' });
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  expect(readSceneRecords(a, 'a')).toEqual(readSceneRecords(b, 'a'));
  expect(readSceneRecords(a, 'a').scene.items).toHaveLength(3);
  expect(readSceneRecords(a, 'b').scene.items).toHaveLength(1);
});

test('QA long script yields all 300 independent scene sheets', () => {
  const d = parseFountain(Array.from({length: 300}, (_, i) => `INT. ROOM ${i} - DAY\n\nA lamp waits.\n`).join('\n'));
  const b = computeBreakdown(d);
  expect(b.scenes).toHaveLength(300);
  expect(new Set(b.scenes.map(s => s.scene.id)).size).toBe(300);
});

test('QA dual dialogue cast and props flow into one scene sheet', () => {
  const d = parseFountain('INT. ROOM - DAY\n\nALICE\nA lamp.\n\nBOB ^\nA coat.\n');
  expect(d.blocks.some(b => b.kind !== 'line')).toBe(true);
  d.meta.tags = [{id:'lamp',name:'Lamp',category:'Props',color:'#fff',element:true}];
  for (const block of d.blocks) {
    if (block.kind === 'line') continue;
    for (const col of block.columns) for (const line of col) {
      if (line.runs.some(r => r.text.includes('lamp'))) line.runs = [{text:'A lamp.',tags:['lamp']}];
    }
  }
  const b = computeBreakdown(d);
  expect(b.scenes).toHaveLength(1);
  expect(b.scenes[0].items.cast.map(x => x.name)).toEqual(['ALICE','BOB']);
  expect(b.scenes[0].items.props[0].name).toBe('Lamp');
});
