import { test, expect } from '@playwright/test';
import { asAdmin, newUserContext } from './helpers';

test('owner and read-only admin can release orphan locks, but cannot release a current member lock', async ({ page, browser }) => {
  await asAdmin(page);
  const owner = await newUserContext(browser, 'Lock owner', `qa14-owner-${Date.now()}@example.com`);
  try {
    const { user } = await (await owner.page.request.get('/api/me')).json();
    const { project } = await (await owner.page.request.post('/api/projects', { data: { name: 'Orphan locks' } })).json();
    const doc = { format: 'inkwell-screenplay', version: 1, document: { meta: { template: 'feature' }, blocks: [
      { kind: 'line', id: 'orphan-owner', type: 'action', lockedBy: 'departed', runs: [{ text: 'Owner release' }] },
      { kind: 'line', id: 'orphan-admin', type: 'action', lockedBy: 'departed', runs: [{ text: 'Admin release' }] },
      { kind: 'line', id: 'current', type: 'action', lockedBy: user.id, runs: [{ text: 'Current member' }] },
    ] } };
    const { document } = await (await owner.page.request.post(`/api/projects/${project.id}/import`, { multipart: { file: { name: 'locks.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) } } })).json();
    const route = `/api/docs/${document.id}/release-orphan-lock`;
    expect((await owner.page.request.post(route, { data: { lineId: 'orphan-owner' } })).status()).toBe(200);
    expect((await page.request.post(route, { data: { lineId: 'orphan-admin' } })).status()).toBe(200);
    expect((await page.request.post(route, { data: { lineId: 'current' } })).status()).toBe(409);
    const { script } = await (await owner.page.request.get(`/api/docs/${document.id}/script`)).json();
    expect(script.blocks.map((line: { lockedBy?: string }) => line.lockedBy)).toEqual([undefined, undefined, user.id]);
    expect(script.blocks.map((line: { runs: { text: string }[] }) => line.runs[0].text)).toEqual(['Owner release', 'Admin release', 'Current member']);
  } finally { await owner.ctx.close(); }
});
