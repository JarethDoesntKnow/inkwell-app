import { readElementRecords, scriptWithElementNames } from '@inkwell/shared/modules/breakdown';
import { ydocToScript } from '@inkwell/shared/kernel';
// builder: inspect current records and projected tags; raw storage keeps immutable keys and script definitions.
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { addManualItem, readSceneRecords } from '@inkwell/shared/modules/breakdown';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { readMeta, replaceScriptInYdoc } from '@inkwell/shared/kernel';
import { seqIds, type Line } from '@inkwell/shared/kernel';
import { buildProjectGraph, graphNeighbors, matchesGraphQuery } from '../../../test/breakdown-graph-fixture.js';
import { renameElement, storedElementName } from './rename.js';
import { findElementTag, suggestName } from './tagging.js';

function script() {
  const d = parseFountain('INT. KITCHEN - NIGHT\n\nMaya grabs a red umbrella.\n\nMAYA\nHello.\n\nEXT. STREET - DAY\n\nThe old man opens the umbrella at the docks.\n', { genId: seqIds() });
  d.meta.tags = [
    { id: 't1', name: 'Red umbrella', color: '#a371f7', category: 'Props', element: true },
    { id: 't2', name: 'GRANDPA', color: '#e5534b', category: 'Cast', element: true },
    { id: 't3', name: 'THE DOCKS', color: '#57ab5a', category: 'Locations', element: true },
  ];
  const lines = d.blocks as Line[];
  lines[1].runs = [{ text: 'Maya grabs a ' }, { text: 'red umbrella', tags: ['t1'] }, { text: '.' }];
  const last = lines[lines.length - 1];
  last.runs = [{ text: 'The old man', tags: ['t2'] }, { text: ' opens the ' }, { text: 'umbrella', tags: ['t1'] }, { text: ' at ' }, { text: 'the docks', tags: ['t3'] }, { text: '.' }];
  return d;
}

describe('breakdown elements are entities in the graph, with backlinks', () => {
  const s = script();
  const scenes = (s.blocks as Line[]).filter((l) => l.type === 'scene').map((l) => l.id);
  const graph = buildProjectGraph([{ id: 'doc', name: 'Draft', kind: 'script', script: s }], [], [], {
    elements: { 'props:red umbrella': { name: 'Red umbrella', category: 'props', status: 'Sourced' }, 'vfx:rain': { name: 'Rain', category: 'vfx' } },
    manual: { doc: { [scenes[0]]: [{ category: 'vehicles', name: 'Taxi' }] } },
  });
  const near = graphNeighbors(graph);
  test('one node per element, linked from every scene that uses it', () => {
    const umbrella = graph.nodes.filter((n) => n.label === 'Red umbrella');
    expect(umbrella).toHaveLength(1);
    expect(umbrella[0]).toMatchObject({ id: 'element:props:red umbrella', kind: 'element', category: 'props' });
    expect([...near.get('element:props:red umbrella')!].sort()).toEqual(scenes.map((id) => `scene:doc:${id}`).sort());
    expect(graph.nodes.some((n) => n.kind === 'tag')).toBe(false);
  });
  test('cast and location tags link to the character and location nodes', () => {
    expect(near.get('character:GRANDPA')).toEqual(new Set([`scene:doc:${scenes[1]}`]));
    expect(near.get('location:THE DOCKS')).toEqual(new Set([`scene:doc:${scenes[1]}`]));
    expect(graph.nodes.filter((n) => n.kind === 'location').map((n) => n.label).sort()).toEqual(['KITCHEN', 'STREET', 'THE DOCKS']);
  });
  test('hand-added elements and unused records are nodes too', () => {
    expect(near.get('element:vehicles:taxi')).toEqual(new Set([`scene:doc:${scenes[0]}`]));
    expect(graph.nodes.find((n) => n.id === 'element:vfx:rain')).toBeTruthy();
    expect(near.get('element:vfx:rain')!.size).toBe(0);
  });
  test('elements are searchable by type, category and status', () => {
    const umbrella = graph.nodes.find((n) => n.id === 'element:props:red umbrella')!;
    expect(matchesGraphQuery(umbrella, 'type:element category:props sourced')).toBe(true);
    expect(matchesGraphQuery(umbrella, 'category:wardrobe')).toBe(false);
    const scene = graph.nodes.find((n) => n.id === `scene:doc:${scenes[0]}`)!;
    expect(matchesGraphQuery(scene, 'tag:"Red umbrella"')).toBe(true);
  });
  test('notes can wikilink to an element', () => {
    const g = buildProjectGraph(
      [
        { id: 'doc', name: 'Draft', kind: 'script', script: s },
        { id: 'n', name: 'Props list', kind: 'notes', markdown: 'Buy the [[Red umbrella]] and a [[Missing thing]].' },
      ],
      [],
      [],
      {},
    );
    expect(g.edges.some((e) => e.kind === 'wikilink' && e.source === 'note:n' && e.target === 'element:props:red umbrella')).toBe(true);
    expect(g.nodes.some((n) => n.id.startsWith('unresolved:') && !n.exists)).toBe(true);
  });
});

describe('renaming an element', () => {
  function setup() {
    const project = new Y.Doc();
    const sdoc = new Y.Doc();
    replaceScriptInYdoc(sdoc, script());
    project.getMap('elements').set('props:red umbrella', { name: 'Red umbrella', category: 'props', status: 'Sourced' });
    project.getMap('elements').set('props:keys', { name: 'Keys', category: 'props' });
    addManualItem(project, 'doc', 's9', { category: 'props', name: 'Red umbrella' });
    return { project, sdoc };
  }
  test('moves the record, the script tags and the hand-added items together', () => {
    const { project, sdoc } = setup();
    expect(renameElement(project, [sdoc], 'props:red umbrella', '  Blue  parasol ')).toBeNull();
    expect(project.getMap('elements').has('props:red umbrella')).toBe(true);
    expect(readElementRecords(project)['props:blue parasol']).toEqual({ name: 'Blue parasol', category: 'props', status: 'Sourced' });
    expect(scriptWithElementNames(project, ydocToScript(sdoc)).meta.tags!.find((t) => t.id === 't1')!.name).toBe('Blue parasol');
    expect(scriptWithElementNames(project, ydocToScript(sdoc)).meta.tags!.find((t) => t.id === 't2')!.name).toBe('GRANDPA');
    expect(readSceneRecords(project, 'doc').s9.items).toEqual([{ category: 'props', name: 'Blue parasol' }]);
  });
  test('refuses an empty name and a name that is already taken, changing nothing', () => {
    const { project, sdoc } = setup();
    expect(renameElement(project, [sdoc], 'props:red umbrella', '   ')).toMatch(/name/);
    expect(renameElement(project, [sdoc], 'props:red umbrella', 'KEYS')).toMatch(/already exists/);
    expect(readElementRecords(project)['props:red umbrella']).toMatchObject({ name: 'Red umbrella' });
    expect(scriptWithElementNames(project, ydocToScript(sdoc)).meta.tags!.find((t) => t.id === 't1')!.name).toBe('Red umbrella');
  });
  test('a name over the limit is stored cut, and the stored key is the one the tab follows', () => {
    const { project, sdoc } = setup();
    const long = 'A'.repeat(121);
    expect(renameElement(project, [sdoc], 'props:red umbrella', long)).toBeNull();
    const stored = storedElementName('props:red umbrella', long);
    expect(stored).toBe('A'.repeat(120));
    expect(readElementRecords(project)[`props:${stored.toLowerCase()}`]).toMatchObject({ name: stored });
    expect(storedElementName('props:x', '  Blue   parasol  ')).toBe('Blue parasol');
  });
  test('a change of capitals only keeps the same record', () => {
    const { project, sdoc } = setup();
    expect(renameElement(project, [sdoc], 'props:red umbrella', 'RED Umbrella')).toBeNull();
    expect(readElementRecords(project)['props:red umbrella']).toEqual({ name: 'RED Umbrella', category: 'props', status: 'Sourced' });
    expect(readSceneRecords(project, 'doc').s9.items).toEqual([{ category: 'props', name: 'RED Umbrella' }]);
  });
});

describe('tagger helpers', () => {
  test('names suggested from the selected words', () => {
    expect(suggestName('props', '  red   umbrella, ')).toBe('Red umbrella');
    expect(suggestName('props', 'iPhone')).toBe('iPhone');
    expect(suggestName('cast', 'the old man')).toBe('THE OLD MAN');
    expect(suggestName('Locations', '“the docks”')).toBe('THE DOCKS');
    expect(suggestName('props', 'x'.repeat(500))).toHaveLength(120);
  });
  test('one tag definition per element: found again whatever the capitals or spacing', () => {
    const tags = script().meta.tags!;
    expect(findElementTag(tags, 'Props', 'RED  umbrella')?.id).toBe('t1');
    expect(findElementTag(tags, 'wardrobe', 'Red umbrella')).toBeUndefined();
    expect(findElementTag(tags, 'cast', 'grandpa')?.id).toBe('t2');
    // a legacy cast tag names no single character, so it is never reused
    expect(findElementTag([{ id: 'x', name: 'GRANDPA', color: '', category: 'Cast' }], 'cast', 'Grandpa')).toBeUndefined();
  });
});
