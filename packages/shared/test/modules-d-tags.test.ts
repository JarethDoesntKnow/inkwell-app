import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { elementKey } from '@inkwell/shared/modules/breakdown';
import { readMeta, readTags } from '@inkwell/shared/kernel';
import { removeTagDef, setTagDef } from '@inkwell/shared/modules/tagging-filters';

test('legacy tag lists migrate on write, preserving order and resolving old element names', () => {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('tags', [
    { id: 'old', name: 'Umbrella', category: 'props', element: true },
    { id: 'keep', name: 'Weather', color: '#fff' },
    { id: 'remove', name: 'Delete me', color: '#fff' },
    { id: '', name: 'Invalid' },
  ]);
  meta.set(`alias:${elementKey('props', 'Umbrella')}`, { name: 'Parasol', category: 'props' });
  expect(readMeta(doc).tags?.map(tag => tag.name)).toEqual(['Parasol', 'Weather', 'Delete me']);

  setTagDef(doc, { id: 'new', name: 'Night', color: '#000' });
  removeTagDef(doc, 'remove');
  expect(meta.has('tags')).toBe(false);
  expect(meta.get('tag:old')).toMatchObject({ name: 'Umbrella', color: '#8b949e' });
  expect(readTags(doc).map(tag => [tag.id, tag.name])).toEqual([['old', 'Parasol'], ['keep', 'Weather'], ['new', 'Night']]);
  doc.destroy();
});

test('concurrent definitions on legacy replicas converge without losing either definition', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  a.getMap('meta').set('tags', [{ id: 'old', name: 'Weather', color: '#fff' }]);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  setTagDef(a, { id: 'a', name: 'Wind', color: '#123' });
  setTagDef(b, { id: 'b', name: 'Rain', color: '#456' });
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  expect(readMeta(a).tags).toEqual(readMeta(b).tags);
  expect(readTags(a).map(tag => tag.id).sort()).toEqual(['a', 'b', 'old']);
  a.destroy();
  b.destroy();
});
