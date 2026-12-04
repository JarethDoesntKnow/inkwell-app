import { expect, test } from '@playwright/test';
import { asAdmin } from './helpers';

test('closing ReadAloud aborts pending server synthesis', async ({ page }) => {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (input !== '/api/tts') return fetch(input, init);
      document.documentElement.dataset.synthesis = 'pending';
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          document.documentElement.dataset.synthesis = 'aborted';
          reject(init.signal?.reason);
        }, { once: true });
      });
    };
  });

  await asAdmin(page);
  const { integrations } = await (await page.request.get('/api/admin/settings')).json();
  const settings = await page.request.patch('/api/admin/settings', {
    data: { tts: { kind: 'openai', url: 'http://127.0.0.1:1' } },
  });
  expect(settings.ok()).toBe(true);
  try {
    const { project } = await (await page.request.post('/api/projects', { data: { name: 'Server speech cleanup' } })).json();
    const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
      multipart: { file: { name: 'scene.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ROOM - DAY\n\nAn action.\n') } },
    })).json();
    await page.goto(`/p/${project.id}/d/${document.id}`);
    await expect(page.getByText('Saved & synced')).toBeVisible();

    await page.keyboard.press('Control+Alt+r');
    const dialog = page.getByRole('dialog', { name: 'ReadAloud' });
    await dialog.getByLabel('Voice engine').selectOption('server');
    await dialog.getByRole('button', { name: 'Play from cursor' }).click();
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-synthesis', 'pending');
    await dialog.getByRole('button', { name: 'Close ReadAloud' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(root).toHaveAttribute('data-synthesis', 'aborted');
  } finally {
    await page.request.patch('/api/admin/settings', { data: { tts: integrations.tts } });
  }
});
