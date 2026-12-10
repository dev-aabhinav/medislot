import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// Seeded demo accounts (apps/api/src/db/seed.ts).
export const ACCOUNTS = {
  patient: 'asha.patel@example.com',
  patient2: 'rahul.mehta@example.com',
  doctor: 'meera.iyer@example.com',
  admin: 'admin.lotus@example.com',
};
export const PASSWORD = 'demo-password';

export async function logIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  // Login navigates away from /login (the Log out button may be inside the phone menu).
  await expect(page).not.toHaveURL(/\/login/);
}

// Opens Dr Meera Iyer's page and moves through the days until one has a free
// slot; returns that slot's button.
export async function firstFreeSlot(page: Page) {
  await page.goto('/doctors?q=Meera');
  await page.getByRole('link', { name: /Dr Meera Iyer/ }).click();
  await expect(page.getByRole('heading', { name: 'Dr Meera Iyer' })).toBeVisible();
  const days = page.getByRole('group', { name: 'Choose a day' }).getByRole('button');
  const count = await days.count();
  for (let i = 0; i < count; i++) {
    await days.nth(i).click();
    const free = page.locator('ul button:not([disabled])', { hasText: /\d:\d\d/ });
    // Wait for either some slot buttons or the "no hours" message.
    await expect(
      page
        .getByText(/No hours on this day/)
        .or(page.locator('ul button', { hasText: /\d:\d\d/ }).first()),
    ).toBeVisible();
    if ((await free.count()) > 0) return free.first();
  }
  throw new Error('No free slot in the next two weeks');
}
