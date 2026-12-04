import { expect, test } from 'vitest';
import { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { mkLine, blocksToPmJson, screenplaySchema, type ScriptDoc } from '@inkwell/shared/kernel';
import { type Layout } from '@inkwell/shared/modules/pagination';
import { exportPdf } from '@inkwell/shared/modules/pdf';
import { extractPdfItems } from '../../../server/src/modules/pdf/public.js';
import { paginationKey, paginationPlugin } from '#modules/pagination';

test('editor and PDF lay out locked pages with dual dialogue on the same pages', async () => {
  const doc: ScriptDoc = {
    meta: { template: 'feature', sceneNumbers: { show: false, locked: false }, lockedPages: { locked: true, anchors: [
      { blockId: 'last', offset: 0, label: '2' },
    ] } },
    blocks: [
      mkLine('scene', 'INT. ROOM - DAY', 'first'),
      { kind: 'columns', variant: 'dual', id: 'dual', columns: [
        [mkLine('character', 'MAYA', 'maya'), mkLine('dialogue', 'Blue lantern.', 'left')],
        [mkLine('character', 'SOL', 'sol'), mkLine('dialogue', 'Red lantern.', 'right')],
      ] },
      ...Array.from({ length: 35 }, (_, i) => mkLine('action', `Beat ${i + 1}.`, `beat-${i}`)),
      mkLine('scene', 'EXT. LOT - NIGHT', 'last'),
    ],
  };
  const plugin = paginationPlugin({
    getMeta: () => doc.meta, pageView: () => true, includeDeleted: () => false,
    filter: () => null, focusMode: () => false, me: () => '', onLayout() {},
  });
  let state = EditorState.create({ doc: screenplaySchema.nodeFromJSON(blocksToPmJson(doc.blocks)), plugins: [plugin] });
  const view = { get state() { return state; }, dispatch(tr: Parameters<EditorView['dispatch']>[0]) { state = state.apply(tr); } };
  plugin.spec.view!(view as EditorView).destroy?.();
  const layout: Layout = paginationKey.getState(state)!.layout!;
  expect(layout.pages.map(page => page.label)).toEqual(['1', '1A', '2']);
  expect(layout.linePage.get('left')).toBe(0);
  expect(layout.linePage.get('right')).toBe(0);

  const pdf = await extractPdfItems(await exportPdf(doc, { titlePage: false }));
  expect(pdf.pages).toBe(layout.pages.length);
  for (const [index, page] of layout.pages.entries()) {
    const actual = pdf.items.filter(item => item.page === index + 1).map(item => item.str.trim()).filter(Boolean);
    const expected = page.lines.map(line => line.runs.map(run => run.text).join('').trim()).filter(Boolean);
    expect(actual.filter(text => text !== `${page.label}.`).sort()).toEqual(expected.sort());
  }
});
