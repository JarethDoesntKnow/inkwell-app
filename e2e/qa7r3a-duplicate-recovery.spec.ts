import { HocuspocusProvider } from '@hocuspocus/provider';
import { positionBetween, productionText, projectShots, writeFields } from '@inkwell/shared/modules/shot-list';
import { createFrame, projectStoryboard } from '@inkwell/shared/modules/storyboard';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createShot, shotProject } from './fixtures/shots';

async function connect(page: Page, projectId: string) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === 'inkwell_session')!;
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    name: 'project:' + projectId, url: `ws://localhost:${process.env.E2E_PORT}/collab`,
    token: session.value + ':0', document: doc, WebSocketPolyfill: WebSocket,
  });
  await expect.poll(() => provider.isSynced).toBe(true);
  return { doc, provider, close() { provider.destroy(); doc.destroy(); } };
}

test('Duplicate project preserves the recovered frame-to-shot relationship and copies both assets', async ({ page }, info) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Shot to undo');
  const peer = await connect(page, projectId);
  try {
    await expect.poll(() => projectShots(peer.doc, docId, null).shots.length).toBe(1);
    const shotId = projectShots(peer.doc, docId, null).shots[0].id;
    async function upload(background: string) {
      const buffer = await sharp({ create: { width: 12, height: 12, channels: 3, background } }).png().toBuffer();
      const response = await page.request.post('/api/projects/' + projectId + '/production-media', {
        multipart: { scope: 'project', file: { name: background + '.png', mimeType: 'image/png', buffer } },
      });
      expect(response.ok()).toBeTruthy();
      return (await response.json()).assetId as string;
    }
    const shotAsset = await upload('red');
    const frameAsset = await upload('blue');
    const imageId = crypto.randomUUID();
    writeFields(peer.doc, docId, [
      ['shotImageFields', imageId, 'exists', true], ['shotImageFields', imageId, 'shotId', shotId],
      ['shotImageFields', imageId, 'assetId', shotAsset], ['shotImageFields', imageId, 'position', positionBetween(null, null)],
    ]);
    productionText(peer.doc, 'shotImageAlt', docId, imageId)!.insert(0, 'Red reference description');
    createFrame(peer.doc, docId, shotId, { assetId: frameAsset, caption: 'Peer storyboard caption' });
    await expect.poll(() => peer.provider.hasUnsyncedChanges).toBe(false);
    const inspector = page.getByRole('region', { name: 'Shot inspector' });
    await inspector.getByRole('button', { name: 'Storyboard', exact: true }).focus();
    await page.keyboard.press('Control+z');
    await expect.poll(() => projectShots(peer.doc, docId, null).shots[0]?.incomplete).toBe(true);
    await expect.poll(() => projectShots(peer.doc, docId, null).shots[0]?.images[0]?.alt).toBe('Red reference description');
    expect(projectStoryboard(peer.doc, docId, null).recovery[0]).toMatchObject({ shotId, caption: 'Peer storyboard caption' });
    await page.screenshot({ path: info.outputPath('shot-after-creation-undo.png') });

    const response = await page.request.post('/api/projects/' + projectId + '/duplicate', { data: { name: 'Recovery copy' } });
    expect(response.ok()).toBeTruthy();
    const { project } = await response.json() as { project: { id: string; documents: { id: string; kind: string }[] } };
    const copy = await connect(page, project.id);
    try {
      const scopes = project.documents.filter(doc => doc.kind === 'script');
      const frames = scopes.flatMap(({ id }) => projectStoryboard(copy.doc, id, null).recovery.map(frame => ({ scope: id, frame })));
      expect(frames).toHaveLength(1);
      const { frame, scope } = frames[0];
      const shots = projectShots(copy.doc, scope, null).recovery;
      expect(shots).toHaveLength(1);
      const shot = shots[0];
      expect(shot.images[0]).toMatchObject({ alt: 'Red reference description' });
      expect(frame.caption).toBe('Peer storyboard caption');
      for (const [oldId, newId] of [[shotAsset, shot.images[0].assetId], [frameAsset, frame.assetId]]) {
        const original = await page.request.get('/api/projects/' + projectId + '/production-media/' + oldId);
        const duplicated = await page.request.get('/api/projects/' + project.id + '/production-media/' + newId);
        expect(duplicated.ok()).toBeTruthy();
        expect(await duplicated.body()).toEqual(await original.body());
      }
      expect(frame.shotId).toBe(shot.id);
    } finally { copy.close(); }
  } finally { peer.close(); }
});
