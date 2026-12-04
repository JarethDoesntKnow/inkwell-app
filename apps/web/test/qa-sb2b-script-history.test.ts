import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { anchorShot, productionText, readRegisters, shotSources, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard, setFrameAsset } from '@inkwell/shared/modules/storyboard';
import { parseFountain } from '@inkwell/shared/modules/transfer';
import * as shots from '../src/modules/shot-list/history.js';
import * as storyboard from '../src/modules/storyboard/history.js';

const modules = [
  { name: 'Shot List', map: 'shotFields', field: 'shotNotes', history: shots },
  { name: 'Storyboard', map: 'storyboardFields', field: 'frameCaption', history: storyboard },
] as const;

const exchange = (from: Y.Doc, to: Y.Doc) =>
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

describe('SB10 / SB18: per-script undo/redo with peers and text isolation', () => {
  for (const { name, map, field, history } of modules) {
    test(`${name} Undo and Redo stay in the active script and preserve a peer edit`, () => {
      const local = new Y.Doc();
      const peer = new Y.Doc();
      try {
        const scriptA = 'script-a';
        const scriptB = 'script-b';
        const text = productionText(local, field, scriptA, scriptA)!;
        const title = (doc: Y.Doc, script: string) =>
          readRegisters(doc, script, [map]).data.get(map)?.get(script)?.get('title');

        for (const script of [scriptA, scriptB]) {
          history.edit(local, script, origin => {
            writeFields(local, script, [[map, script, 'title', 'Local ' + script]], origin,
              () => { if (script === scriptA) text.insert(0, 'Local text'); });
          }, script === scriptA ? [text] : []);
        }
        exchange(local, peer);
        const peerText = productionText(peer, field, scriptA, scriptA)!;
        peerText.insert(peerText.length, ' Peer text');
        exchange(peer, local);

        const activeHistory = history.history(local, scriptA);
        activeHistory.undo();
        exchange(local, peer);
        for (const doc of [local, peer]) {
          expect(title(doc, scriptA)).toBeUndefined();
          expect(title(doc, scriptB)).toBe('Local script-b');
          expect(productionText(doc, field, scriptA, scriptA)?.toString()).toBe(' Peer text');
        }
        expect(activeHistory.canUndo()).toBe(false);
        activeHistory.redo();
        exchange(local, peer);
        for (const doc of [local, peer]) {
          expect(title(doc, scriptA)).toBe('Local script-a');
          expect(title(doc, scriptB)).toBe('Local script-b');
          expect(productionText(doc, field, scriptA, scriptA)?.toString()).toBe('Local text Peer text');
        }
      } finally {
        local.destroy();
        peer.destroy();
      }
    });
  }

  test('SB10: Storyboard focused caption/alt Undo stays isolated from structural Undo, preserves peer edits and asset pointers, and surfaces peer orphan text in Recovery', () => {
    const local = new Y.Doc();
    const peer = new Y.Doc();
    const scriptA = 'script-a';
    const scriptB = 'script-b';
    const source = shotSources(parseFountain('INT. STUDIO - DAY\n\nOpening beat.'));
    const [, line] = [...source.printable.keys()];
    const asset1 = crypto.randomUUID();
    const asset2 = crypto.randomUUID();

    try {
      const shotA = anchorShot(local, scriptA, source, [line], () => false, { title: 'Shot A' });
      const shotB = anchorShot(local, scriptB, source, [line], () => false, { title: 'Shot B' });
      let frameA = '';
      storyboard.edit(local, scriptA, origin => {
        frameA = createFrame(local, scriptA, shotA, { assetId: asset1 }, origin);
      });
      storyboard.edit(local, scriptB, origin => {
        createFrame(local, scriptB, shotB, { assetId: asset1 }, origin);
      });
      exchange(local, peer);

      const caption = productionText(local, 'frameCaption', scriptA, frameA)!;
      const alt = productionText(local, 'frameAlt', scriptA, frameA)!;
      const captionOrigin = Symbol('caption-input');
      const altOrigin = Symbol('alt-input');
      const captionMgr = storyboard.textHistory(caption);
      const altMgr = storyboard.textHistory(alt);
      captionMgr.addTrackedOrigin(captionOrigin);
      altMgr.addTrackedOrigin(altOrigin);

      local.transact(() => caption.insert(0, 'Local caption'), captionOrigin);
      local.transact(() => alt.insert(0, 'Local alt'), altOrigin);
      storyboard.edit(local, scriptA, origin => setFrameAsset(local, scriptA, frameA, asset2, origin));
      exchange(local, peer);

      const peerCaption = productionText(peer, 'frameCaption', scriptA, frameA)!;
      peerCaption.insert(peerCaption.length, ' +peer');
      exchange(peer, local);

      captionMgr.undo();
      exchange(local, peer);
      expect(caption.toString()).toBe(' +peer');
      expect(alt.toString()).toBe('Local alt');
      expect(projectStoryboard(local, scriptA, source).active[0].assetId).toBe(asset2);

      const structA = storyboard.history(local, scriptA);
      structA.undo();
      exchange(local, peer);
      expect(projectStoryboard(local, scriptA, source).active[0].assetId).toBe(asset1);
      expect(projectStoryboard(local, scriptB, source).active).toHaveLength(1);
      expect(caption.toString()).toBe(' +peer');

      structA.undo();
      exchange(local, peer);
      const projA = projectStoryboard(local, scriptA, source);
      expect(projA.active).toHaveLength(0);
      expect(projA.recovery.some(f => f.id === frameA && f.caption === ' +peer')).toBe(true);
      expect(projectStoryboard(local, scriptB, source).active).toHaveLength(1);

      structA.redo();
      structA.redo();
      exchange(local, peer);
      const restored = projectStoryboard(local, scriptA, source).active.find(f => f.id === frameA)!;
      expect(restored.assetId).toBe(asset2);
      expect(restored.caption).toBe(' +peer');
    } finally {
      local.destroy();
      peer.destroy();
    }
  });
});
