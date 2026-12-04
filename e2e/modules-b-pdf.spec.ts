import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { getDocument, PasswordResponses } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { asAdmin } from './helpers';

test('batch export encrypts every recipient PDF and preserves its watermark', async ({ page }) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Protected batch' } })).json();
  const docId = project.documents[0].id;
  const password = 'Batch passphrase';
  const response = await page.request.post(`/api/docs/${docId}/export/pdf-batch`, {
    data: { password, recipients: ['Producer One', 'Producer Two'] },
  });
  expect(response.ok()).toBeTruthy();
  const files = unzipSync(await response.body());
  expect(Object.keys(files)).toEqual(['Protected batch - Producer One.pdf', 'Protected batch - Producer Two.pdf']);
  for (const [name, data] of Object.entries(files)) {
    const options = { disableFontFace: true, useSystemFonts: false };
    const locked = getDocument({ data: data.slice(), ...options });
    try {
      await expect(locked.promise).rejects.toMatchObject({ code: PasswordResponses.NEED_PASSWORD });
    } finally {
      await locked.destroy();
    }
    const task = getDocument({ data: data.slice(), password, ...options });
    try {
      const pdf = await task.promise;
      const text = await (await pdf.getPage(pdf.numPages)).getTextContent();
      const recipient = name.includes('One') ? 'ONE' : 'TWO';
      expect(text.items.flatMap(item => 'str' in item ? [item.str] : []).join(' ')).toContain(`PRODUCER ${recipient}`);
    } finally {
      await task.destroy();
    }
  }
});
