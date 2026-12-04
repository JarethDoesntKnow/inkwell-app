import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { anchorShot, projectShots, shotSources, textRoot } from '@inkwell/shared/modules/shot-list';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import { attachUpload } from '../src/modules/shot-list/attachment.js';
import { build } from '../src/modules/shot-list/graph.js';

const docId = 'studio-script';

function fixture(project: Y.Doc) {
  const script = parseFountain('INT. STUDIO - DAY\n\nA camera rolls.');
  const source = shotSources(script);
  const lineId = [...source.printable.keys()].at(-1)!;
  const shotId = anchorShot(project, docId, source, [lineId], () => false, { title: 'Camera' });
  return { script, source, lineId, shotId };
}

test('graph labels and references remain usable when the shot notes have the wrong shared type', () => {
  const project = new Y.Doc();
  try {
    const { script, lineId, shotId } = fixture(project);
    project.getArray(textRoot('shotNotes', docId, shotId)).push(['Invalid notes']);
    const graph = build({
      project, documents: [{ id: docId, name: 'Studio', kind: 'script', script }],
      characters: [], locations: [], base: { nodes: [], edges: [] },
    });
    expect(graph.nodes).toEqual([
      expect.objectContaining({ kind: 'shot', label: '1-1 Camera', sourceLineIds: [lineId] }),
    ]);
  } finally {
    project.destroy();
  }
});

test('an upload cannot publish an attachment after local edit access has ended', () => {
  const project = new Y.Doc();
  try {
    const { source, shotId } = fixture(project);
    const before = Y.encodeStateAsUpdate(project);
    const completed = { docId, shotId, id: crypto.randomUUID(), assetId: crypto.randomUUID() };
    expect(() => attachUpload(project, completed, () => false, 'test')).toThrow('Editing access changed');
    expect(Y.encodeStateAsUpdate(project)).toEqual(before);
    expect(projectShots(project, docId, source).shots[0].images).toEqual([]);
  } finally {
    project.destroy();
  }
});
