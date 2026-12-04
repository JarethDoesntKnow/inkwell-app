import { expect, test, type Page } from '@playwright/test';
// builder: pdfText moved into apps/server/src/modules/pdf/public.ts in the modular-monolith refactor
import { extractPdfItems } from '../apps/server/src/modules/pdf/public.js';
import { asAdmin } from './helpers';

/** Tester report: no button anywhere to edit the title page (it was only in the command palette). */

async function openScript(page: Page) {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: `Title page ${Date.now()}` } })).json();
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Pilot.fountain', mimeType: 'text/plain', buffer: Buffer.from('INT. ATTIC - DAY\n\nThe roof leaks.\n') } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.locator('.pm-script:visible')).toContainText('The roof leaks.');
  return { pid: project.id as string, docId: document.id as string };
}

test('the Title page button beside Export edits and saves the title page', async ({ page }) => {
  await openScript(page);
  await page.getByRole('button', { name: 'Title page', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Title page' });
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('THE LEAK');
  await dialog.getByRole('textbox', { name: 'Author(s)' }).fill('Ann Lee');
  await dialog.getByRole('button', { name: 'Save title page' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Title page', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Title page' }).getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('THE LEAK');
});

test('Edit title page in the Export dialog returns to Export with its settings and exports an encrypted PDF', async ({ page }) => {
  await openScript(page);
  await page.getByRole('button', { name: 'Export / print' }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export', exact: true });
  const editTitlePage = exportDialog.getByRole('button', { name: 'Edit title page…' });
  const password = exportDialog.getByLabel(/^Password to open the PDF/);
  const notes = exportDialog.getByRole('checkbox', { name: /^PDF with notes/ });
  const includeTitle = exportDialog.getByLabel('Include title page');
  const range = exportDialog.getByLabel('Export range');
  const secret = 'title-page-test-password';
  await exportDialog.getByPlaceholder(/Jane Producer/).fill('Studio Reader');
  await password.fill(secret);
  await notes.check();
  await includeTitle.uncheck();
  await range.selectOption('pages');
  await exportDialog.getByLabel('From page').selectOption('1');

  async function expectExportDraft() {
    await expect(exportDialog).toBeVisible();
    await expect(editTitlePage).toBeFocused();
    await expect(exportDialog.getByPlaceholder(/Jane Producer/)).toHaveValue('Studio Reader');
    await expect(password).toHaveValue(secret);
    await expect(notes).toBeChecked();
    await expect(includeTitle).not.toBeChecked();
    await expect(range).toHaveValue('pages');
    await expect(exportDialog.getByLabel('From page')).toHaveValue('1');
  }

  // Save in the title page editor keeps all Export settings including password
  await editTitlePage.click();
  const dialog = page.getByRole('dialog', { name: 'Title page' });
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('FROM EXPORT');
  await dialog.getByRole('button', { name: 'Save title page' }).click();
  await expectExportDraft();

  // Cancel in the title page editor also goes back to Export with all settings
  await editTitlePage.click();
  await expect(dialog.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('FROM EXPORT');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expectExportDraft();

  // Escape in the title page editor also goes back to Export with all settings
  await editTitlePage.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expectExportDraft();

  // Password must stay in component memory only (not URL, localStorage, sessionStorage or IndexedDB)
  const leaked = await page.evaluate(async (needle) => {
    const hits: string[] = [];
    if (location.href.includes(needle)) hits.push('url');
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if ((localStorage.getItem(k) || '').includes(needle)) hits.push(`localStorage:${k}`);
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)!;
      if ((sessionStorage.getItem(k) || '').includes(needle)) hits.push(`sessionStorage:${k}`);
    }
    if (indexedDB.databases) {
      for (const info of await indexedDB.databases()) {
        if (!info.name) continue;
        const found = await new Promise<boolean>((resolve) => {
          const req = indexedDB.open(info.name!);
          req.onerror = () => resolve(false);
          req.onsuccess = () => {
            const db = req.result;
            const names = [...db.objectStoreNames];
            if (!names.length) { db.close(); return resolve(false); }
            const tx = db.transaction(names, 'readonly');
            let hit = false;
            for (const name of names) {
              const all = tx.objectStore(name).getAll();
              all.onsuccess = () => {
                if (JSON.stringify(all.result).includes(needle)) hit = true;
              };
            }
            tx.oncomplete = () => { db.close(); resolve(hit); };
            tx.onerror = () => { db.close(); resolve(hit); };
          };
        });
        if (found) hits.push(`indexedDB:${info.name}`);
      }
    }
    return hits;
  }, secret);
  expect(leaked).toEqual([]);

  // Exported PDF must actually be encrypted with the preserved password
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportDialog.getByRole('button', { name: 'Export', exact: true }).click(),
  ]);
  const bytes = Buffer.concat(await (await download.createReadStream()).toArray());
  expect(bytes.toString('latin1')).toContain('/Encrypt');
  await expect(extractPdfItems(bytes)).rejects.toThrow(/password/i);

  // Opening Export fresh starts with an empty password
  await page.getByRole('button', { name: 'Export / print' }).click();
  await expect(exportDialog).toBeVisible();
  await expect(password).toHaveValue('');
});

test('print preview has an Edit title page button and shows the change', async ({ page }) => {
  await openScript(page);
  await page.getByRole('button', { name: 'Export / print' }).click();
  await page.getByRole('dialog', { name: 'Export', exact: true }).getByRole('button', { name: 'Print preview' }).click();
  await page.getByRole('button', { name: 'Edit title page', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Title page' });
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill('PREVIEWED');
  await dialog.getByRole('textbox', { name: 'Author(s)' }).fill('Ann Lee');
  await dialog.getByRole('button', { name: 'Save title page' }).click();
  await expect(page.getByLabel('Title page', { exact: true }).filter({ hasText: 'PREVIEWED' })).toBeVisible();
});

test('only scripts get the Title page button, and it fits on a phone', async ({ page, browser }, testInfo) => {
  const { pid } = await openScript(page);
  const note = (await (await page.request.post(`/api/projects/${pid}/docs`, { data: { kind: 'notes', name: 'Ideas' } })).json()).document;
  await page.goto(`/p/${pid}/d/${note.id}`);
  await expect(page.getByRole('button', { name: 'Export / print' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Title page', exact: true })).toHaveCount(0);
  const phone = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await phone.newPage();
  const script = (await (await p.request.get(`/api/projects/${pid}`)).json()).project.documents.find((d: { kind: string }) => d.kind === 'script');
  await p.goto(`/p/${pid}/d/${script.id}`);
  const button = p.getByRole('button', { name: 'Title page', exact: true });
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await p.screenshot({ path: testInfo.outputPath('phone-title-page.png') });
  await button.tap();
  await expect(p.getByRole('dialog', { name: 'Title page' })).toBeVisible();
  await phone.close();
});
