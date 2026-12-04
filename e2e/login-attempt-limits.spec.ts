import { expect, test } from '@playwright/test';
import { newUserContext } from './helpers';

// builder: Use a throwaway account. Locking the shared admin would sign out every later spec on this server for 15 minutes.
test('the login form shows the rate-limit message', async ({ browser, page }) => {
  const email = `limited-${Date.now()}@example.com`;
  const { ctx } = await newUserContext(browser, 'Limited Writer', email);
  await ctx.close();
  for (let i = 0; i < 10; i++) {
    const response = await page.request.post('/api/auth/login', { data: { email, password: 'wrong' } });
    expect(response.status()).toBe(401);
  }
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Too many attempts. Try again in a few minutes.');
});
