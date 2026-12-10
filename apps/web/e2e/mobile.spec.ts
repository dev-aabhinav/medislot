import { expect, test } from '@playwright/test';
import { ACCOUNTS, logIn } from './helpers.ts';

// Runs on a phone-sized screen (see playwright.config.ts).
test('navigation folds into a menu on phones', async ({ page }) => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeHidden();
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'Find a doctor' }).click();
  await expect(page.getByRole('heading', { name: 'Find a doctor' })).toBeVisible();
});

test('pages fit the screen without sideways scrolling', async ({ page }) => {
  await logIn(page, ACCOUNTS.patient);
  for (const path of ['/', '/doctors', '/appointments', '/lab']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
  }
});
