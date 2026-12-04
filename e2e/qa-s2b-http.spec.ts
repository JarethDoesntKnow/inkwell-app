import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { createShot, shotProject } from './fixtures/shots';

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const png = (background = 'blue') => sharp({ create: { width: 10, height: 10, channels: 3, background } }).png().toBuffer();

async function clientError(label: string, response: APIResponse | Promise<APIResponse>) {
  const result = await response;
  const body = await result.text();
  expect(result.status(), `${label}: ${body.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
  expect(result.status(), `${label}: ${body.slice(0, 200)}`).toBeLessThan(500);
  expect(body.length, label + ' explains the error').toBeGreaterThan(0);
}

async function withImage(page: Page) {
  const ids = await shotProject(page);
  await createShot(page, 'Master');
  await page.getByLabel('Add reference image').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: await png() });
  const reference = page.locator('.shot-reference[src^="/api/"]');
  await expect(reference).toHaveCount(1);
  await expect(page.locator('.shot-summary:visible')).toContainText('Saved');
  const assetId = (await reference.getAttribute('src'))!.split('/production-media/')[1].split('?')[0];
  return { ...ids, assetId };
}

test('S8 S15 malformed shot export, media and share-link requests get a clear 4xx', async ({ page }) => {
  const { projectId, docId, assetId } = await withImage(page);
  const other = (await (await page.request.post('/api/projects', { data: { name: 'Foreign' } })).json()).project;
  const foreignDoc = other.documents.find((doc: { kind: string }) => doc.kind === 'script').id as string;
  const media = `/api/projects/${projectId}/production-media`;
  const r = page.request;

  for (const path of [
    `/api/docs/${randomUUID()}/shot-list/csv`, `/api/docs/${docId}/shot-list/xml`, `/api/docs/${docId}/shot-list/`,
    `/api/docs/${'x'.repeat(4000)}/shot-list/pdf`, `/api/docs/%E0%A4%A/shot-list/csv`, `/api/docs/${docId}/shot-list/%00`,
    `${media}/not-a-uuid`, `${media}/${randomUUID()}`, `${media}/${assetId}?variant=../../db`, `${media}/..%2F..%2Fdb.sqlite`,
    `/api/projects/${other.id}/production-media/${assetId}`, `/api/public/share/short/media/${assetId}`,
    `/api/public/share/${'a'.repeat(32)}/media/${assetId}`, `/api/public/share/%E0%A4%A/media/${assetId}`,
  ]) await clientError('GET ' + path, r.get(path));

  const image = { name: 'reference.png', mimeType: 'image/png', buffer: await png() };
  await clientError('raw body', r.post(media, { data: Buffer.from('not multipart'), headers: { 'content-type': 'application/octet-stream' } }));
  await clientError('no boundary', r.post(media, { data: Buffer.from('x'), headers: { 'content-type': 'multipart/form-data' } }));
  await clientError('garbage multipart', r.post(media, { data: Buffer.from('--b\r\nnonsense'), headers: { 'content-type': 'multipart/form-data; boundary=b' } }));
  await clientError('missing docId', r.post(media, { multipart: { file: image } }));
  await clientError('missing file', r.post(media, { multipart: { docId } }));
  await clientError('file as text', r.post(media, { multipart: { docId, file: 'not a file' } }));
  await clientError('foreign script', r.post(media, { multipart: { docId: foreignDoc, file: image } }));
  await clientError('long docId', r.post(media, { multipart: { docId: 'd'.repeat(500), file: image } }));
  await clientError('empty file', r.post(media, { multipart: { docId, file: { ...image, buffer: Buffer.alloc(0) } } }));
  await clientError('mismatched type', r.post(media, { multipart: { docId, file: { ...image, mimeType: 'image/jpeg' } } }));
  await clientError('svg', r.post(media, { multipart: { docId, file: { name: 'x.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') } } }));
  await clientError('truncated png', r.post(media, { multipart: { docId, file: { ...image, buffer: image.buffer.subarray(0, 40) } } }));
  await clientError('bad idempotency key', r.post(media, { multipart: { docId, file: image }, headers: { 'Idempotency-Key': '../../x' } }));

  const shares = `/api/projects/${projectId}/share-links`;
  for (const body of ['{', 'null', '[]', '"shot-list"', '42']) {
    await clientError('share body ' + body, r.post(shares, { data: body, headers: { 'content-type': 'application/json' } }));
  }
  for (const data of [
    { kind: 'shot-list' }, { kind: 'shot-list', docId: foreignDoc }, { kind: 'shot-list', docId, resourceId: 'shot' },
    { kind: 'shot-list', docId, expiresDays: -1 }, { kind: 'shot-list', docId, expiresDays: 'soon' }, { kind: { toString: null } },
    { kind: 'shot-list', docId: { $ne: null } },
  ]) await clientError('share ' + JSON.stringify(data).slice(0, 80), r.post(shares, { data }));
  const long = await r.post(shares, { data: { kind: 'shot-list', docId, label: 'x'.repeat(10_000) } });
  expect(long.status()).toBeLessThan(500);
  if (long.ok()) expect((await long.json()).link.label.length).toBeLessThanOrEqual(120);
  await clientError('revoke unknown', r.delete(`${shares}/${'b'.repeat(32)}`));
});

test('S8 S9 malformed and hostile imports get a clear 4xx and leave exports working', async ({ page }) => {
  const { projectId, docId } = await withImage(page);
  const r = page.request;
  const fresh = `/api/projects/${projectId}/import`, inPlace = `/api/docs/${docId}/import`;
  const file = (name: string, buffer: Buffer, mimeType = 'application/octet-stream') => ({ multipart: { file: { name, mimeType, buffer } } });

  await clientError('no file', r.post(fresh, { multipart: { other: 'x' } }));
  await clientError('in-place bad mode', r.post(inPlace + '?mode=everything', file('a.json', Buffer.from('{}'), 'application/json')));
  for (const [name, text] of [
    ['empty.json', ''], ['brace.json', '{'], ['null.json', 'null'], ['array.json', '[]'], ['string.json', '"x"'],
    ['future.json', '{"version":999}'], ['broken.fdx', '<FinalDraft><Content><Paragraph'],
    ['garbage.inkwell-production.zip', 'PK\u0003\u0004garbage'], ['empty.inkwell-production.zip', ''],
  ] as const) {
    await clientError('new ' + name, r.post(fresh, file(name, Buffer.from(text))));
    await clientError('merge ' + name, r.post(inPlace + '?mode=merge', file(name, Buffer.from(text))));
  }

  const laughs = '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">]>' +
    '<FinalDraft><Content><Paragraph Type="Action"><Text>&d;</Text></Paragraph></Content></FinalDraft>';
  const entity = await r.post(fresh, file('entity.fdx', Buffer.from(laughs)));
  expect(entity.status()).toBeLessThan(500);
  if (entity.ok()) {
    const text = await (await r.get(`/api/docs/${(await entity.json()).document.id}/export/txt`)).text();
    expect(text.length, 'DTD entities are not expanded').toBeLessThan(5_000);
  }

  const json = await (await r.get(`/api/docs/${docId}/export/json`)).json();
  const paths: (string | number)[][] = [];
  const walk = (value: unknown, path: (string | number)[], inside: boolean) => {
    if (inside) paths.push(path);
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        walk(child, [...path, Array.isArray(value) ? Number(key) : key], inside || /shot|production|asset|media/i.test(key));
      }
    }
  };
  walk(json, [], false);
  expect(paths.length, 'the export carries shot data').toBeGreaterThan(5);
  const hostile: unknown[] = [null, [], {}, 'x', -1, 1e308, true, '__proto__', { __proto__: { polluted: true } }, 'a'.repeat(70_000), [[[[[]]]]], { v: 'x', t: [1e300, -1], w: '' }];
  const step = Math.max(1, Math.floor(paths.length / 60));
  const failures: string[] = [];
  for (let i = 0; i < paths.length; i += step) {
    const mutated = structuredClone(json);
    const path = paths[i];
    let parent: Record<string | number, unknown> = mutated;
    for (const key of path.slice(0, -1)) parent = parent[key] as Record<string | number, unknown>;
    parent[path.at(-1)!] = hostile[i % hostile.length];
    const buffer = Buffer.from(JSON.stringify(mutated));
    const label = path.join('.') + ' = ' + JSON.stringify(hostile[i % hostile.length]).slice(0, 30);
    const created = await r.post(fresh, file('mutated.json', buffer, 'application/json'));
    if (created.status() >= 500) failures.push('new ' + created.status() + ' ' + label);
    else if (created.ok()) {
      const id = (await created.json()).document.id;
      for (const format of ['csv', 'pdf']) {
        const exported = await r.get(`/api/docs/${id}/shot-list/${format}?recovery=true`);
        if (exported.status() >= 500) failures.push(`export ${format} ${exported.status()} after ${label}`);
      }
      const share = await r.post(`/api/projects/${projectId}/share-links`, { data: { kind: 'shot-list', docId: id } });
      if (share.ok()) {
        const status = (await r.get('/api/public/share/' + (await share.json()).link.token)).status();
        if (status >= 500) failures.push(`share ${status} after ${label}`);
      }
    }
    if (i % (step * 4) === 0) {
      const merged = await r.post(inPlace + '?mode=merge', file('mutated.json', buffer, 'application/json'));
      if (merged.status() >= 500) failures.push('merge ' + merged.status() + ' ' + label);
    }
  }
  expect(failures).toEqual([]);

  const pkg = await (await r.get(`/api/docs/${docId}/export/production-package`)).body();
  const zipFailures: string[] = [];
  for (let i = 1; i <= 24; i++) {
    const at = Math.floor(pkg.length * i / 25);
    const variants: [string, Buffer][] = [['truncated@' + at, pkg.subarray(0, at)]];
    const flipped = Buffer.from(pkg);
    flipped[at] ^= 0xff;
    variants.push(['flipped@' + at, flipped]);
    for (const [label, buffer] of variants) {
      const response = await r.post(fresh, file('Coverage.inkwell-production.zip', buffer, 'application/zip'));
      if (response.status() >= 500) zipFailures.push(label + ' ' + response.status() + ' ' + (await response.text()).slice(0, 80));
    }
  }
  expect(zipFailures).toEqual([]);
  for (const format of ['csv', 'pdf']) expect((await r.get(`/api/docs/${docId}/shot-list/${format}`)).status()).toBe(200);
});

test('S14 shared images stop resolving after shot deletion, script deletion, project deletion and for other share kinds', async ({ page, browser }) => {
  const { projectId, docId, assetId } = await withImage(page);
  const shares = `/api/projects/${projectId}/share-links`;
  const shot = (await (await page.request.post(shares, { data: { kind: 'shot-list', docId } })).json()).link.token as string;
  const breakdown = await page.request.post(shares, { data: { kind: 'breakdown', docId } });
  expect(breakdown.ok(), await breakdown.text()).toBe(true);
  const breakdownToken = (await breakdown.json()).link.token as string;
  const guest = await browser.newContext();
  try {
    const g = guest.request;
    const image = (token: string, variant = '') => g.get(`/api/public/share/${token}/media/${assetId}${variant}`);
    expect((await image(shot)).status()).toBe(200);
    expect((await image(shot, '?variant=thumb')).status()).toBe(200);
    expect((await image(breakdownToken)).status(), 'a breakdown share must not serve shot images').toBe(404);
    expect((await g.get(`/api/projects/${projectId}/production-media/${assetId}`)).status()).toBeGreaterThanOrEqual(401);

    await button(page, 'Delete shot').click();
    await expect(button(page, 'Restore shot')).toBeVisible();
    await expect(page.locator('.shot-summary:visible')).toContainText('Saved');
    await expect.poll(async () => (await image(shot)).status()).toBe(404);
    expect(await (await g.get('/api/public/share/' + shot)).text()).not.toContain(assetId);
    await button(page, 'Restore shot').click();
    await expect.poll(async () => (await image(shot)).status()).toBe(200);

    expect((await page.request.delete('/api/docs/' + docId)).ok()).toBe(true);
    expect((await image(shot)).status()).toBe(404);
    expect((await g.get('/api/public/share/' + shot)).status()).toBe(404);
    expect((await page.request.delete('/api/projects/' + projectId)).ok()).toBe(true);
    expect((await image(shot)).status()).toBe(404);
    expect((await page.request.get(`/api/projects/${projectId}/production-media/${assetId}`)).status()).toBeGreaterThanOrEqual(400);
  } finally { await guest.close(); }
});

test('S16 concurrent retries with one upload key publish one asset and other users cannot reuse the key', async ({ page, browser }) => {
  const { projectId, docId } = await shotProject(page);
  const media = `/api/projects/${projectId}/production-media`;
  const buffer = await png('red');
  const send = (key: string, request = page.request) => request.post(media, { multipart: { docId, file: { name: 'r.png', mimeType: 'image/png', buffer } }, headers: { 'Idempotency-Key': key } });
  const key = 'qa-s2b-' + randomUUID();
  const results = await Promise.all([send(key), send(key), send(key)]);
  const statuses = results.map(result => result.status());
  expect(statuses.every(status => status === 201 || status === 429), statuses.join()).toBe(true);
  const ids = new Set(await Promise.all(results.filter(result => result.ok()).map(async result => (await result.json()).assetId)));
  expect(ids.size).toBe(1);
  const retry = await send(key);
  expect(retry.status()).toBe(201);
  expect((await retry.json()).assetId).toBe([...ids][0]);

  const stranger = await browser.newContext();
  try {
    await stranger.request.post('/api/auth/signup', { data: { name: 'Stranger', email: `qa-s2b-${randomUUID()}@example.com`, password: 'password123' } });
    await clientError('non-member upload', send(key, stranger.request));
    await clientError('non-member read', stranger.request.get(`${media}/${[...ids][0]}`));
  } finally { await stranger.close(); }
});

test('S8 S9 a package renamed by the browser imports as a package', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Packaged');
  const pkg = await (await page.request.get(`/api/docs/${docId}/export/production-package`)).body();
  for (const name of ['Coverage.INKWELL-PRODUCTION.ZIP', 'Coverage.inkwell-production (1).zip', 'Coverage.zip']) {
    const response = await page.request.post(`/api/projects/${projectId}/import`, { multipart: { file: { name, mimeType: 'application/zip', buffer: pkg } } });
    expect(response.ok(), name + ': ' + (await response.text()).slice(0, 120)).toBe(true);
    const id = (await response.json()).document.id;
    expect(await (await page.request.get(`/api/docs/${id}/shot-list/csv`)).text(), name + ' kept its shots').toContain('Packaged');
  }
});

test('S8 non-package and corrupt zip archives are refused with 4xx instead of imported as script text', async ({ page }) => {
  const { projectId, docId } = await shotProject(page);
  await createShot(page, 'Packaged');
  // builder: production packages are recognized by manifest content regardless of filename (including
  // Coverage.zip), so test refusal with an actual non-package ZIP (no manifest/script.json) and a corrupt ZIP.
  const nonPackage = Buffer.from(zipSync({ 'readme.txt': strToU8('not an inkwell production package') }));
  for (const [name, buffer] of [['non-package.zip', nonPackage], ['corrupt.zip', Buffer.from('PK\u0003\u0004garbage')]] as const) {
    await clientError('import ' + name, page.request.post(`/api/projects/${projectId}/import`, { multipart: {
      file: { name, mimeType: 'application/zip', buffer },
    } }));
  }
});

test('S14 public share denies removed images, unattached/other-script images, recovery shots and revoked links', async ({ page, browser }) => {
  const { projectId, docId, assetId: firstAsset } = await withImage(page);
  // Attach a second image to the same shot so we can remove only one.
  await page.getByLabel('Add reference image').setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: await png('green') });
  const refs = page.locator('.shot-reference[src^="/api/"]');
  await expect(refs).toHaveCount(2);
  await expect(page.locator('.shot-summary:visible')).toContainText('Saved');
  const srcs = await refs.evaluateAll(imgs => imgs.map(img => img.getAttribute('src')!));
  const secondAsset = srcs.map(s => s.split('/production-media/')[1].split('?')[0]).find(id => id !== firstAsset)!;

  // Upload an unattached image to the same project.
  const orphanRes = await page.request.post(`/api/projects/${projectId}/production-media`, {
    multipart: { docId, file: { name: 'orphan.png', mimeType: 'image/png', buffer: await png('yellow') } },
  });
  expect(orphanRes.status()).toBe(201);
  const orphanAsset = (await orphanRes.json()).assetId as string;

  const shares = `/api/projects/${projectId}/share-links`;
  const token = (await (await page.request.post(shares, { data: { kind: 'shot-list', docId } })).json()).link.token as string;
  const guest = await browser.newContext();
  try {
    const g = guest.request;
    const media = (id: string, variant = '') => g.get(`/api/public/share/${token}/media/${id}${variant}`);
    expect((await media(firstAsset)).status()).toBe(200);
    expect((await media(secondAsset)).status()).toBe(200);
    expect((await media(orphanAsset)).status(), 'unattached project image must not be served by public share').toBe(404);

    // Remove the first image from the shot; it must stop resolving while the second remains reachable.
    await page.getByRole('button', { name: 'Remove image', exact: true }).first().click();
    await expect(refs).toHaveCount(1);
    await expect(page.locator('.shot-summary:visible')).toContainText('Saved');
    await expect.poll(async () => (await media(firstAsset)).status()).toBe(404);
    await expect.poll(async () => (await media(firstAsset, '?variant=thumb')).status()).toBe(404);
    expect((await media(secondAsset)).status()).toBe(200);

    // Revoke the share link; both JSON and image URLs (full + thumb) must return 404.
    expect((await page.request.delete(`${shares}/${token}`)).ok()).toBe(true);
    expect((await g.get(`/api/public/share/${token}`)).status()).toBe(404);
    expect((await media(secondAsset)).status()).toBe(404);
    expect((await media(secondAsset, '?variant=thumb')).status()).toBe(404);
  } finally { await guest.close(); }
});

test('S13 viewer and commenter roles can read/export via HTTP but are refused all shot-list mutations', async ({ page, browser }) => {
  const { projectId, docId, assetId } = await withImage(page);
  const shares = `/api/projects/${projectId}/share-links`;
  const existingToken = (await (await page.request.post(shares, { data: { kind: 'shot-list', docId } })).json()).link.token as string;
  const exportJson = await (await page.request.get(`/api/docs/${docId}/export/json`)).body();
  const img = { name: 'r.png', mimeType: 'image/png', buffer: await png('purple') };

  for (const role of ['viewer', 'commenter'] as const) {
    const email = `qa-s2b-http-${role}-${randomUUID()}@example.com`;
    const ctx = await browser.newContext();
    try {
      await ctx.request.post('/api/auth/signup', { data: { name: role, email, password: 'password123' } });
      expect((await page.request.post(`/api/projects/${projectId}/members`, { data: { email, role } })).ok()).toBe(true);
      const r = ctx.request;
      // Read/export endpoints succeed.
      expect((await r.get(`/api/docs/${docId}/shot-list/csv`)).status(), role + ' csv').toBe(200);
      expect((await r.get(`/api/docs/${docId}/shot-list/pdf`)).status(), role + ' pdf').toBe(200);
      expect((await r.get(`/api/docs/${docId}/export/production-package`)).status(), role + ' package').toBe(200);
      expect((await r.get(`/api/projects/${projectId}/production-media/${assetId}`)).status(), role + ' media read').toBe(200);
      // Mutation endpoints return 403.
      expect((await r.post(`/api/projects/${projectId}/production-media`, { multipart: { docId, file: img } })).status(), role + ' media upload').toBe(403);
      expect((await r.get(shares)).status(), role + ' list shares').toBe(403);
      expect((await r.post(shares, { data: { kind: 'shot-list', docId } })).status(), role + ' create share').toBe(403);
      expect((await r.delete(`${shares}/${existingToken}`)).status(), role + ' revoke share').toBe(403);
      expect((await r.post(`/api/projects/${projectId}/import`, { multipart: { file: { name: 'a.json', mimeType: 'application/json', buffer: exportJson } } })).status(), role + ' project import').toBe(403);
      expect((await r.post(`/api/docs/${docId}/import?mode=restore`, { multipart: { file: { name: 'a.json', mimeType: 'application/json', buffer: exportJson } } })).status(), role + ' in-place import').toBe(403);
    } finally { await ctx.close(); }
  }
});
