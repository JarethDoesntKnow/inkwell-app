import { expect, test } from '@playwright/test';
import { asAdmin } from './helpers';

test('Find jumps between distant matches while keeping the search controls usable', async ({ page }, testInfo) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Find navigation' } })).json();
  const passage = (count: number) => Array.from({ length: count }, (_, i) => `The rain continues outside, beat ${i + 1}.`).join('\n\n');
  const script = `INT. STUDIO - DAY\n\n${passage(90)}\n\nA very bad surprise.\n\n${passage(90)}\n\nA very bad ending.\n`;
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Long script.fountain', mimeType: 'text/plain', buffer: Buffer.from(script) } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  const editor = page.getByRole('textbox', { name: 'Screenplay' });
  await expect(editor).toContainText('A very bad ending.');
  await editor.locator('.el').first().click();
  await page.keyboard.press('Control+f');
  const find = page.getByRole('textbox', { name: 'Find', exact: true });
  await find.fill('very bad');

  const current = editor.locator('.find-match.current');
  const expectMatch = async (index: number, line: string) => {
    await expect(page.getByRole('search')).toContainText(`${index} of 2`);
    await expect(editor.locator('.el').filter({ has: page.locator('.find-match.current'), hasText: line })).toHaveCount(1);
    await expect(current).toBeInViewport({ ratio: 0.75 });
  };

  await expectMatch(1, 'A very bad surprise.');
  await expect(find).toBeFocused();
  await find.press('Enter');
  await expectMatch(2, 'A very bad ending.');
  await expect(find).toBeFocused();
  await find.press('Shift+Enter');
  await expectMatch(1, 'A very bad surprise.');
  await page.getByRole('button', { name: 'Previous match' }).click();
  await expectMatch(2, 'A very bad ending.');
  await page.getByRole('button', { name: 'Next match' }).click();
  await expectMatch(1, 'A very bad surprise.');
  await page.screenshot({ path: testInfo.outputPath('find-match.png') });
});

test('Find wraps inside a split pane at 390px and Escape from Next closes Find', async ({ page }, testInfo) => {
  await asAdmin(page);
  const { project } = await (await page.request.post('/api/projects', { data: { name: 'Find split narrow' } })).json();
  const script = 'INT. STUDIO - DAY\n\nA lantern flickers.\n\nA second lantern glows.\n';
  const { document } = await (await page.request.post(`/api/projects/${project.id}/import`, {
    multipart: { file: { name: 'Narrow.fountain', mimeType: 'text/plain', buffer: Buffer.from(script) } },
  })).json();
  await page.goto(`/p/${project.id}/d/${document.id}`);
  await expect(page.getByRole('textbox', { name: 'Screenplay' })).toContainText('A second lantern glows.');

  // Open a split pane, then shrink viewport to 390px
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await expect(page.locator('.script-tab')).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });

  const activePane = page.locator('.leaf.active-leaf .script-tab');
  const activeEditor = activePane.getByRole('textbox', { name: 'Screenplay' });
  await activeEditor.locator('.el').first().click();
  await page.keyboard.press('Control+f');

  const search = activePane.getByRole('search');
  await expect(search).toBeVisible();
  const findInput = search.getByRole('textbox', { name: 'Find', exact: true });
  await findInput.fill('lantern');
  await expect(search).toContainText('1 of 2');

  const paneBox = (await activePane.boundingBox())!;
  const controls = [
    findInput,
    search.getByRole('button', { name: 'Previous match' }),
    search.getByRole('button', { name: 'Next match' }),
    search.getByRole('button', { name: 'Replace…' }),
    search.getByRole('button', { name: 'Close find' }),
  ];
  for (const control of controls) {
    await expect(control).toBeVisible();
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(paneBox.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(paneBox.x + paneBox.width + 1);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  await page.screenshot({ path: testInfo.outputPath('find-split-390.png') });

  // Focus Next match, press Escape: closes Find and returns focus to the screenplay
  const nextBtn = search.getByRole('button', { name: 'Next match' });
  await nextBtn.click();
  await expect(search).toContainText('2 of 2');
  await expect(nextBtn).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(activeEditor).toBeFocused();
});
