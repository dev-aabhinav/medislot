import { expect, test } from '@playwright/test';
import { ACCOUNTS, logIn } from './helpers.ts';

test('Concurrency Lab: 100 simultaneous requests, all four strategies, zero double bookings', async ({
  page,
}) => {
  await logIn(page, ACCOUNTS.patient);
  await page.goto('/lab');
  // Wait for the doctor list, so the day buttons exist before we count them.
  await expect(page.getByLabel('Doctor')).toBeVisible();
  // First day with a free slot.
  const days = page.getByRole('group', { name: 'Choose a day' }).getByRole('button');
  for (let i = 0; i < (await days.count()); i++) {
    await days.nth(i).click();
    const free = page.locator('ul button:not([disabled])', { hasText: /\d:\d\d/ });
    await expect(page.getByText('No free slots this day').or(free.first())).toBeVisible();
    if ((await free.count()) > 0) {
      await free.first().click();
      break;
    }
  }
  await page.getByRole('button', { name: '100', exact: true }).click();
  await page.getByRole('button', { name: 'Fire 100 requests' }).click();

  await expect(page.getByText(/Zero double bookings/)).toBeVisible({ timeout: 45_000 });
  const rows = page.locator('table tbody tr');
  await expect(rows).toHaveCount(4);
  for (const name of ['pessimistic', 'optimistic', 'constraint', 'serializable']) {
    const row = page.locator('tr', { hasText: name });
    // Columns: strategy, won, … , double bookings (last).
    await expect(row.locator('td').nth(1)).toHaveText('1');
    await expect(row.locator('td').last()).toHaveText('0');
  }
});
