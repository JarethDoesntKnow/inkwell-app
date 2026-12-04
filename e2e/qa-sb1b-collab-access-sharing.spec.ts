import { test, expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';
import { newUserContext } from './helpers';

const OUT_DIR = process.env.E2E_OUT || 'test-results/qa-sb1b-out';

async function pngBuffer(color: string, width = 32, height = 18) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

async function addMember(ownerPage: Page, projectId: string, email: string, role: 'editor' | 'commenter' | 'viewer') {
  const res = await ownerPage.request.post(`/api/projects/${projectId}/members`, { data: { email, role } });
  expect(res.ok(), await res.text()).toBe(true);
}

async function getUserId(userPage: Page): Promise<string> {
  const res = await userPage.request.get('/api/me');
  expect(res.ok(), await res.text()).toBe(true);
  const body = (await res.json()) as { user: { id: string } };
  return body.user.id;
}

test('SB1, SB2, SB3: two editors work offline concurrently (create, caption/alt, replace, reorder, cross-shot move) and converge on reconnect', async ({ page, context, browser }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Master');
  await page.getByRole('button', { name: 'Open script' }).click();
  await createShot(page, 'Close up', 'car leaves');

  // Create collaborator editor in a second browser context.
  const peerEmail = `qa-sb1b-collab-${Date.now()}@example.com`;
  const { ctx: peerCtx, page: peer } = await newUserContext(browser, 'Collab Editor', peerEmail);
  const peerErrors: string[] = [];
  peer.on('pageerror', err => peerErrors.push(err.message));

  try {
    await addMember(page, projectId, peerEmail, 'editor');

    // Open Storyboard on both pages.
    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shot1A = page.locator('article.sb-group').filter({ hasText: '1-1 Master' });
    const shot2A = page.locator('article.sb-group').filter({ hasText: '2-1 Close up' });
    await expect(shot1A).toBeVisible();

    // Seed Frame 1 (image + caption + alt) and Frame 2 (blank) online first.
    const red = await pngBuffer('red');
    await shot1A.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'seed-red.png', mimeType: 'image/png', buffer: red });
    const inspectorA = page.getByRole('region', { name: 'Frame inspector' });
    await expect(inspectorA.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspectorA.getByLabel('Caption', { exact: true }).fill('Base:');
    await inspectorA.getByLabel('Image description (alt text)').fill('Alt:');

    await shot1A.getByRole('button', { name: 'Add blank frame' }).click();
    await inspectorA.getByLabel('Caption', { exact: true }).fill('Mover frame');
    await expect(page.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });

    // Open same storyboard in Peer context and verify sync.
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shot1B = peer.locator('article.sb-group').filter({ hasText: '1-1 Master' });
    const shot2B = peer.locator('article.sb-group').filter({ hasText: '2-1 Close up' });
    await expect(shot1B.locator('.sb-card')).toHaveCount(2, { timeout: 20_000 });
    await expect(peer.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });

    // Select Frame 1 in both browsers before going offline.
    await shot1A.locator('.sb-card').first().getByRole('button', { name: 'Inspect' }).click();
    await shot1B.locator('.sb-card').first().getByRole('button', { name: 'Inspect' }).click();
    const inspectorB = peer.getByRole('region', { name: 'Frame inspector' });
    await expect(inspectorA.getByLabel('Caption', { exact: true })).toHaveValue('Base:');
    await expect(inspectorB.getByLabel('Caption', { exact: true })).toHaveValue('Base:');

    // Both editors go offline simultaneously!
    await context.setOffline(true);
    await peerCtx.setOffline(true);
    try {
      // Editor A: concurrent caption & alt typing, new offline frame in Shot 1.
      const capA = inspectorA.getByLabel('Caption', { exact: true });
      await capA.click();
      await capA.press('End');
      await page.keyboard.type(' [A-cap]');
      const altA = inspectorA.getByLabel('Image description (alt text)');
      await altA.click();
      await altA.press('End');
      await page.keyboard.type(' [A-alt]');

      await shot1A.getByRole('button', { name: 'Add blank frame' }).click();
      await inspectorA.getByLabel('Caption', { exact: true }).fill('Created offline A');

      // Editor B: concurrent caption & alt typing on Frame 1, new offline frame in Shot 2, cross-shot move of Mover frame to Shot 2.
      const capB = inspectorB.getByLabel('Caption', { exact: true });
      await capB.click();
      await capB.press('End');
      await peer.keyboard.type(' [B-cap]');
      const altB = inspectorB.getByLabel('Image description (alt text)');
      await altB.click();
      await altB.press('End');
      await peer.keyboard.type(' [B-alt]');

      await shot2B.getByRole('button', { name: 'Add blank frame' }).click();
      await inspectorB.getByLabel('Caption', { exact: true }).fill('Created offline B');

      await shot1B.locator('.sb-card').filter({ hasText: 'Mover frame' }).getByRole('button', { name: 'Inspect' }).click();
      await inspectorB.getByRole('button', { name: 'Move to shot' }).click();
      const moveDialogB = peer.getByRole('dialog', { name: 'Move frame to shot' });
      await moveDialogB.getByRole('radio', { name: /2-1 Close up/ }).check();
      await moveDialogB.getByRole('button', { name: 'Move frame' }).click();
    } finally {
      await context.setOffline(false);
      await peerCtx.setOffline(false);
    }

    // Wait for reconnect & exact convergence on both browsers (4 total frames: 2 in Shot 1, 2 in Shot 2).
    await expect(page.locator('.sb-summary')).toContainText('4 frames', { timeout: 25_000 });
    await expect(peer.locator('.sb-summary')).toContainText('4 frames', { timeout: 25_000 });
    await expect(page.locator('.sb-summary')).toContainText('Saved', { timeout: 25_000 });
    await expect(peer.locator('.sb-summary')).toContainText('Saved', { timeout: 25_000 });

    await expect(shot1A.locator('.sb-card')).toHaveCount(2);
    await expect(shot1B.locator('.sb-card')).toHaveCount(2);
    await expect(shot2A.locator('.sb-card')).toHaveCount(2);
    await expect(shot2B.locator('.sb-card')).toHaveCount(2);

    // Inspect Frame 1 on both browsers: both offline caption & alt edits converged cleanly!
    await shot1A.locator('.sb-card').filter({ hasText: 'Base:' }).getByRole('button', { name: 'Inspect' }).click();
    await shot1B.locator('.sb-card').filter({ hasText: 'Base:' }).getByRole('button', { name: 'Inspect' }).click();
    const finalCapA = await inspectorA.getByLabel('Caption', { exact: true }).inputValue();
    const finalCapB = await inspectorB.getByLabel('Caption', { exact: true }).inputValue();
    expect(finalCapA).toBe(finalCapB);
    expect(finalCapA).toContain('Base:');
    expect(finalCapA).toContain('[A-cap]');
    expect(finalCapA).toContain('[B-cap]');

    const finalAltA = await inspectorA.getByLabel('Image description (alt text)').inputValue();
    const finalAltB = await inspectorB.getByLabel('Image description (alt text)').inputValue();
    expect(finalAltA).toBe(finalAltB);
    expect(finalAltA).toContain('[A-alt]');
    expect(finalAltA).toContain('[B-alt]');

    await page.screenshot({ path: `${OUT_DIR}/qa-sb1b-collab-desktop.png`, fullPage: true });
    expect(pageErrors).toEqual([]);
    expect(peerErrors).toEqual([]);
  } finally {
    await peerCtx.close();
  }
});

test('SB13: offline replace conflict resolution preserves remote caption, and mid-upload shot deletion blocks attach until restored', async ({ page, context, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Hero Shot');

  const peerEmail = `qa-sb1b-race-${Date.now()}@example.com`;
  const { ctx: peerCtx, page: peer } = await newUserContext(browser, 'Race Editor', peerEmail);

  try {
    await addMember(page, projectId, peerEmail, 'editor');

    await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shotA = page.locator('article.sb-group').filter({ hasText: '1-1 Hero Shot' });
    const inspectorA = page.getByRole('region', { name: 'Frame inspector' });

    const red = await pngBuffer('red');
    const blue = await pngBuffer('blue');
    const green = await pngBuffer('green');
    const yellow = await pngBuffer('yellow');

    await shotA.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'orig-red.png', mimeType: 'image/png', buffer: red });
    await expect(inspectorA.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await inspectorA.getByLabel('Caption', { exact: true }).fill('Keep my caption');
    await expect(page.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });

    await peer.goto(`/p/${projectId}/d/${docId}`);
    await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shotB = peer.locator('article.sb-group').filter({ hasText: '1-1 Hero Shot' });
    await shotB.getByRole('button', { name: 'Inspect' }).first().click();
    const inspectorB = peer.getByRole('region', { name: 'Frame inspector' });
    await expect(inspectorB.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 20_000 });
    const origSrc = await inspectorB.locator('img.sb-image[src^="/api/"]').getAttribute('src');

    // 1. Editor A goes offline and queues image replacement.
    await context.setOffline(true);
    try {
      await inspectorA.getByLabel('Replace image').setInputFiles({ name: 'offline-blue.png', mimeType: 'image/png', buffer: blue });
      await expect(inspectorA.getByText('offline-blue.png · Queued offline')).toBeVisible();

      // Meanwhile online Editor B replaces image with green AND edits caption.
      await inspectorB.getByLabel('Replace image').setInputFiles({ name: 'remote-green.png', mimeType: 'image/png', buffer: green });
      await expect.poll(async () => inspectorB.locator('img.sb-image[src^="/api/"]').getAttribute('src'), { timeout: 25_000 }).not.toBe(origSrc);
      const capB = inspectorB.getByLabel('Caption', { exact: true });
      await capB.click();
      await capB.press('End');
      await peer.keyboard.type(' + remote');
      await expect(peer.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });
    } finally {
      await context.setOffline(false);
    }

    // Editor A reconnects -> sees conflict box without overwriting green automatically!
    await expect(inspectorA.getByText('offline-blue.png · Conflict: a newer image is attached')).toBeVisible({ timeout: 25_000 });
    await expect(inspectorA.getByRole('button', { name: 'Use uploaded image' })).toBeVisible();
    await expect(inspectorA.getByRole('button', { name: 'Keep current image' })).toBeVisible();
    await page.screenshot({ path: `${OUT_DIR}/qa-sb1b-upload-conflict.png`, fullPage: true });

    const remoteSrcBeforeResolve = await inspectorA.locator('img.sb-image[src^="/api/"]').getAttribute('src');
    await inspectorA.getByRole('button', { name: 'Use uploaded image' }).click();
    await expect.poll(async () => inspectorA.locator('img.sb-image[src^="/api/"]').getAttribute('src'), { timeout: 20_000 }).not.toBe(remoteSrcBeforeResolve);
    await expect(inspectorA.getByText('offline-blue.png')).toHaveCount(0);
    // Remote caption edit survived image conflict resolution!
    await expect(inspectorA.getByLabel('Caption', { exact: true })).toHaveValue('Keep my caption + remote');

    // 2. Mid-upload shot deletion race: hold POST /production-media while Peer deletes shot in Shot list!
    let releaseUpload!: () => void;
    const uploadHeld = new Promise<void>(resolve => { releaseUpload = resolve; });
    let sawUploadRequest!: () => void;
    const uploadStarted = new Promise<void>(resolve => { sawUploadRequest = resolve; });
    let uploadPostCount = 0;

    await page.route(`**/api/projects/${projectId}/production-media`, async route => {
      if (route.request().method() === 'POST') {
        uploadPostCount += 1;
        sawUploadRequest();
        await uploadHeld;
      }
      await route.continue();
    });

    await inspectorA.getByLabel('Replace image').setInputFiles({ name: 'mid-delete-yellow.png', mimeType: 'image/png', buffer: yellow });
    await uploadStarted;

    // Peer switches to Shot list and deletes 1-1 Hero Shot while upload is in flight.
    await peer.getByRole('button', { name: 'Open shot list' }).click();
    await peer.getByRole('button', { name: '1-1 Hero Shot' }).click();
    await peer.getByRole('button', { name: 'Delete shot' }).click();
    await expect(page.getByRole('region', { name: 'Recovery' })).toContainText('Deleted shot', { timeout: 20_000 });

    // Release the upload -> must NOT resurrect shot; shows explicit error!
    releaseUpload();
    await expect(inspectorA.getByText(/Restore the shot before attaching/)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('region', { name: 'Recovery' })).toContainText('Deleted shot');

    // Restore the shot, then click Retry -> attaches already-uploaded asset WITHOUT a second POST!
    await page.unroute(`**/api/projects/${projectId}/production-media`);
    await page.getByRole('region', { name: 'Recovery' }).getByRole('button', { name: 'Restore shot' }).click();
    await expect(page.getByRole('region', { name: 'Recovery' })).toHaveCount(0, { timeout: 15_000 });

    const beforeRetrySrc = await inspectorA.locator('img.sb-image[src^="/api/"]').getAttribute('src');
    await inspectorA.getByRole('button', { name: 'Retry' }).click();
    await expect.poll(async () => inspectorA.locator('img.sb-image[src^="/api/"]').getAttribute('src'), { timeout: 20_000 }).not.toBe(beforeRetrySrc);
    expect(uploadPostCount).toBe(1);
  } finally {
    await peerCtx.close();
  }
});

test('SB11: viewer role is strictly read-only in UI and editor downgraded mid-upload is blocked cleanly', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Access Shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const shotA = page.locator('article.sb-group').filter({ hasText: '1-1 Access Shot' });
  const inspectorA = page.getByRole('region', { name: 'Frame inspector' });

  const red = await pngBuffer('red');
  const purple = await pngBuffer('purple');
  await shotA.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'access-red.png', mimeType: 'image/png', buffer: red });
  await expect(inspectorA.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  await inspectorA.getByLabel('Caption', { exact: true }).fill('Read-only caption');
  await expect(page.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });
  const origSrc = await inspectorA.locator('img.sb-image[src^="/api/"]').getAttribute('src');

  const viewerEmail = `qa-sb1b-viewer-${Date.now()}@example.com`;
  const editorEmail = `qa-sb1b-downgrade-${Date.now()}@example.com`;
  const { ctx: viewerCtx, page: viewer } = await newUserContext(browser, 'Read Only Viewer', viewerEmail);
  const { ctx: editorCtx, page: editor } = await newUserContext(browser, 'Downgraded Editor', editorEmail);

  try {
    await addMember(page, projectId, viewerEmail, 'viewer');
    await addMember(page, projectId, editorEmail, 'editor');
    const editorUserId = await getUserId(editor);

    // 1. Viewer UI audit.
    await viewer.goto(`/p/${projectId}/d/${docId}`);
    await viewer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await expect(viewer.locator('.sb-summary')).toContainText('View-only access', { timeout: 20_000 });
    await expect(viewer.getByRole('button', { name: 'Add blank frame' })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Manage share links' })).toHaveCount(0);
    await expect(viewer.locator('.sb-drag')).toHaveCount(0);
    await viewer.locator('article.sb-group').getByRole('button', { name: 'Inspect' }).first().click();
    const viewerInsp = viewer.getByRole('region', { name: 'Frame inspector' });
    await expect(viewerInsp.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 15_000 });
    await expect(viewerInsp.getByText('Read-only caption')).toBeVisible();
    await expect(viewerInsp.getByRole('button', { name: 'Delete frame' })).toHaveCount(0);
    await expect(viewerInsp.getByRole('button', { name: 'Move to shot' })).toHaveCount(0);
    await expect(viewerInsp.getByRole('button', { name: 'Duplicate frame' })).toHaveCount(0);
    await expect(viewerInsp.getByLabel('Caption', { exact: true })).toHaveCount(0);
    await expect(viewerInsp.getByLabel('Replace image')).toHaveCount(0);
    // Viewer CAN preview & export PDF.
    await expect(viewer.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
    await viewer.screenshot({ path: `${OUT_DIR}/qa-sb1b-viewer-readonly.png`, fullPage: true });

    // 2. Downgrade Editor -> Viewer mid-upload!
    await editor.goto(`/p/${projectId}/d/${docId}`);
    await editor.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await editor.locator('article.sb-group').getByRole('button', { name: 'Inspect' }).first().click();
    const editorInsp = editor.getByRole('region', { name: 'Frame inspector' });
    await expect(editorInsp.getByLabel('Replace image')).toBeVisible({ timeout: 15_000 });

    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    let sawReq!: () => void;
    const started = new Promise<void>(r => { sawReq = r; });
    let observedStatus = 0;

    await editor.route(`**/api/projects/${projectId}/production-media`, async route => {
      if (route.request().method() === 'POST') {
        sawReq();
        await held;
        const resp = await route.fetch();
        observedStatus = resp.status();
        await route.fulfill({ response: resp });
        return;
      }
      await route.continue();
    });

    await editorInsp.getByLabel('Replace image').setInputFiles({ name: 'mid-downgrade.png', mimeType: 'image/png', buffer: purple });
    await started;

    // Owner downgrades editor -> viewer before upload reaches server!
    const patch = await page.request.patch(`/api/projects/${projectId}/members/${editorUserId}`, { data: { role: 'viewer' } });
    expect(patch.ok()).toBe(true);

    release();
    await expect.poll(() => observedStatus, { timeout: 15_000 }).toBe(403);
    await expect(editor.locator('.sb-summary')).toContainText('View-only access', { timeout: 20_000 });
    // Frame image remained the original red image!
    await expect(inspectorA.locator('img.sb-image[src^="/api/"]')).toHaveAttribute('src', origSrc!);
  } finally {
    await viewerCtx.close();
    await editorCtx.close();
  }
});

test('SB12: storyboard share link via UI exposes only live frame image and revokes immediately', async ({ page, browser }) => {
  const { projectId } = await shotProject(page);
  await createShot(page, 'Share Shot');

  // Attach private shot reference image and private notes.
  const shotRefPng = await pngBuffer('yellow');
  await page.getByLabel('Notes', { exact: true }).fill('PRIVATE_UI_SHOT_NOTE');
  await page.getByLabel('Add reference image').setInputFiles({ name: 'private-ref.png', mimeType: 'image/png', buffer: shotRefPng });
  const shotRefImg = page.locator('.shot-reference[src^="/api/"]');
  await expect(shotRefImg).toBeVisible({ timeout: 25_000 });
  const shotRefAssetId = (await shotRefImg.getAttribute('src'))!.split('/').at(-1)!.split('?')[0];

  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const group = page.locator('article.sb-group').filter({ hasText: '1-1 Share Shot' });
  const framePng = await pngBuffer('navy');
  await group.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'public-frame.png', mimeType: 'image/png', buffer: framePng });
  const inspector = page.getByRole('region', { name: 'Frame inspector' });
  await expect(inspector.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  await inspector.getByLabel('Caption', { exact: true }).fill('Live shared frame');
  await inspector.getByLabel('Image description (alt text)').fill('Navy shared sketch');
  await expect(page.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });

  // Create share link through the Storyboard toolbar modal UI.
  await page.getByRole('button', { name: 'Manage share links' }).click();
  const modal = page.getByRole('dialog', { name: /Share: Storyboard/ });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('does not include script text, shot notes, shot reference images or recovery items');
  await modal.getByLabel('Link label').fill('Client review');
  await modal.getByRole('button', { name: 'Create view-only link' }).click();
  const linkInput = modal.getByLabel('Link Client review');
  await expect(linkInput).toBeVisible({ timeout: 15_000 });
  const shareUrl = await linkInput.inputValue();
  const token = shareUrl.split('/').at(-1)!;

  const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const guest = await guestCtx.newPage();
    await guest.goto(shareUrl);
    await expect(guest.getByRole('heading', { name: /Share Shot/ })).toBeVisible({ timeout: 15_000 });
    await expect(guest.getByText('Live shared frame')).toBeVisible();
    const sharedImg = guest.getByAltText('Navy shared sketch');
    await expect(sharedImg).toBeVisible();
    const sharedImgSrc = (await sharedImg.getAttribute('src'))!;
    expect((await guest.request.get(sharedImgSrc)).status()).toBe(200);
    // Private shot ref must be 404.
    expect((await guest.request.get(`/api/public/share/${token}/media/${shotRefAssetId}`)).status()).toBe(404);
    await guest.screenshot({ path: `${OUT_DIR}/qa-sb1b-share-guest.png`, fullPage: true });

    // Revoke link via UI button -> immediate 404 and Link not available!
    await modal.getByRole('button', { name: 'Turn off link' }).click();
    await expect(modal.getByText('No links yet.')).toBeVisible({ timeout: 15_000 });
    expect((await guest.request.get(sharedImgSrc)).status()).toBe(404);
    expect((await guest.request.get(`/api/public/share/${token}`)).status()).toBe(404);
    await guest.reload();
    await expect(guest.getByRole('heading', { name: 'Link not available' })).toBeVisible();
  } finally {
    await guestCtx.close();
  }
});

test('SB11 (Bug repro): downgraded viewer with a pending upload conflict must still be able to dismiss/cancel the conflict box', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Conflict Role Shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const shotA = page.locator('article.sb-group').filter({ hasText: '1-1 Conflict Role Shot' });
  const inspA = page.getByRole('region', { name: 'Frame inspector' });

  await shotA.getByLabel('Add image frame to 1-1').setInputFiles({ name: 'c1.png', mimeType: 'image/png', buffer: await pngBuffer('red') });
  await expect(inspA.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('.sb-summary')).toContainText('Saved', { timeout: 15_000 });

  const edEmail = `qa-sb1b-stuck-conflict-${Date.now()}@example.com`;
  const { ctx: edCtx, page: ed } = await newUserContext(browser, 'Conflict Editor', edEmail);
  try {
    await addMember(page, projectId, edEmail, 'editor');
    const edUserId = await getUserId(ed);

    await ed.goto(`/p/${projectId}/d/${docId}`);
    await ed.getByRole('button', { name: 'Storyboard', exact: true }).click();
    await ed.locator('article.sb-group').getByRole('button', { name: 'Inspect' }).first().click();
    const inspEd = ed.getByRole('region', { name: 'Frame inspector' });
    await expect(inspEd.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 15_000 });
    const firstSrc = await inspA.locator('img.sb-image[src^="/api/"]').getAttribute('src');

    // Trigger conflict on Editor 2: go offline, queue blue; owner uploads green; reconnect Editor 2.
    await edCtx.setOffline(true);
    try {
      await inspEd.getByLabel('Replace image').setInputFiles({ name: 'ed-blue.png', mimeType: 'image/png', buffer: await pngBuffer('blue') });
      await expect(inspEd.getByText('ed-blue.png · Queued offline')).toBeVisible();
      await inspA.getByLabel('Replace image').setInputFiles({ name: 'owner-green.png', mimeType: 'image/png', buffer: await pngBuffer('green') });
      await expect.poll(async () => inspA.locator('img.sb-image[src^="/api/"]').getAttribute('src'), { timeout: 25_000 }).not.toBe(firstSrc);
    } finally {
      await edCtx.setOffline(false);
    }

    const conflictBox = inspEd.locator('.sb-upload-box');
    await expect(conflictBox).toContainText('Conflict: a newer image is attached', { timeout: 25_000 });

    // Owner downgrades Editor 2 -> viewer while conflict is showing!
    const patch = await page.request.patch(`/api/projects/${projectId}/members/${edUserId}`, { data: { role: 'viewer' } });
    expect(patch.ok()).toBe(true);
    await expect(ed.locator('.sb-summary')).toContainText('View-only access', { timeout: 20_000 });
    await ed.screenshot({ path: `${OUT_DIR}/qa-sb1b-stuck-conflict-viewer.png`, fullPage: true });

    // Downgraded user must STILL have a button (e.g. Cancel upload / Keep current image) to dismiss the stuck conflict box!
    await expect(conflictBox.getByRole('button')).toHaveCount(1);
  } finally {
    await edCtx.close();
  }
});

test('SB10 (Bug repro): Recovery frame left after creator Undo + peer image attach must be recoverable via Move to shot', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Undo Trap Shot');
  await page.getByRole('region', { name: 'Shot inspector' }).getByRole('button', { name: 'Storyboard', exact: true }).click();
  const shotA = page.locator('article.sb-group').filter({ hasText: '1-1 Undo Trap Shot' });

  const peerEmail = `qa-sb1b-undotrap-${Date.now()}@example.com`;
  const { ctx: peerCtx, page: peer } = await newUserContext(browser, 'Undo Peer', peerEmail);
  try {
    await addMember(page, projectId, peerEmail, 'editor');
    await peer.goto(`/p/${projectId}/d/${docId}`);
    await peer.getByRole('button', { name: 'Storyboard', exact: true }).click();
    const shotB = peer.locator('article.sb-group').filter({ hasText: '1-1 Undo Trap Shot' });
    await expect(shotB).toBeVisible({ timeout: 20_000 });

    // Creator A adds blank frame.
    await shotA.getByRole('button', { name: 'Add blank frame' }).click();
    await expect(shotB.locator('.sb-card')).toHaveCount(1, { timeout: 20_000 });

    // Peer B attaches an image to that frame.
    await shotB.getByRole('button', { name: 'Inspect' }).first().click();
    const inspB = peer.getByRole('region', { name: 'Frame inspector' });
    await inspB.getByLabel('Add image').setInputFiles({ name: 'peer-work.png', mimeType: 'image/png', buffer: await pngBuffer('teal') });
    await expect(inspB.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 25_000 });
    await expect(shotA.locator('img.sb-image[src^="/api/"]')).toBeVisible({ timeout: 20_000 });

    // Creator A presses Undo (Ctrl+Z outside text inputs).
    await page.getByRole('heading', { name: 'Coverage storyboard', level: 1 }).click();
    await page.keyboard.press('Control+z');

    // Frame moves to Recovery on Peer B as incomplete ("Missing shot").
    const recoveryB = peer.getByRole('region', { name: 'Recovery' });
    await expect(recoveryB).toBeVisible({ timeout: 20_000 });
    await peer.screenshot({ path: `${OUT_DIR}/qa-sb1b-recovery-undo-trap.png`, fullPage: true });

    // Peer B clicks the ONLY recovery action ("Move to shot") and chooses 1-1 Undo Trap Shot.
    await recoveryB.getByRole('button', { name: 'Move to shot' }).click();
    const moveDialog = peer.getByRole('dialog', { name: 'Move frame to shot' });
    await moveDialog.getByRole('radio', { name: /1-1 Undo Trap Shot/ }).check();
    await moveDialog.getByRole('button', { name: 'Move frame' }).click();

    // Frame MUST recover onto 1-1 Undo Trap Shot without error!
    await expect(shotB.locator('.sb-card')).toHaveCount(1, { timeout: 10_000 });
    await expect(recoveryB).toHaveCount(0);
  } finally {
    await peerCtx.close();
  }
});
