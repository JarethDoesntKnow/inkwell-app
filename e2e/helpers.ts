import { expect, type Browser, type Page } from '@playwright/test';

export const ADMIN = { name: 'Ada Admin', email: 'ada@example.com', password: 'password123' };

/** Sign in as the admin, running first-run setup if needed. */
export async function asAdmin(page: Page) {
  const setup = await (await page.request.get('/api/setup')).json();
  await page.goto('/');
  if (setup.needsSetup) {
    await page.getByLabel('Name').fill(ADMIN.name);
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password').fill(ADMIN.password);
    await page.getByRole('button', { name: 'Create administrator' }).click();
  } else {
    await page.goto('/login');
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password').fill(ADMIN.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
}

export async function newProject(page: Page, name: string) {
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByPlaceholder('My Screenplay').fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.locator('.pm-script')).toBeVisible();
  await expect(page.getByText('Saved & synced')).toBeVisible({ timeout: 15000 });
}

export async function typeLines(page: Page, lines: (string | { key: string })[]) {
  for (const l of lines) {
    if (typeof l === 'string') await page.keyboard.type(l);
    else await page.keyboard.press(l.key);
  }
}

export function elements(page: Page) {
  return page.locator('.pm-script').evaluate((e) => [...e.querySelectorAll('.el')].map((x) => `${(x as HTMLElement).dataset.type}: ${x.textContent}`));
}

export async function newUserContext(browser: Browser, name: string, email: string) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  const page = await ctx.newPage();
  await page.goto('/signup');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('navigation', { name: 'Ribbon' })).toBeVisible();
  return { ctx, page };
}
