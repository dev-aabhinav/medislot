import { expect, test } from '@playwright/test';
import { ACCOUNTS, firstFreeSlot, logIn } from './helpers.ts';

test('every page shows the demo banner', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Demo only – not for real medical bookings.')).toBeVisible();
  await page.goto('/doctors');
  await expect(page.getByText('Demo only – not for real medical bookings.')).toBeVisible();
});

test('a guest is sent to log in before seeing appointments', async ({ page }) => {
  await page.goto('/appointments');
  await expect(page).toHaveURL(/\/login$/);
});

test('patient searches, holds a slot, confirms, then cancels', async ({ page }) => {
  await logIn(page, ACCOUNTS.patient);
  const slot = await firstFreeSlot(page);
  const time = (await slot.textContent())!.trim();
  await slot.click();

  // The hold panel with its live countdown (starts near 5:00).
  await expect(page.getByText('Held for you')).toBeVisible();
  await expect(page.getByText(/^[45]:\d\d$/)).toBeVisible();

  await page.getByRole('button', { name: 'Confirm booking' }).click();
  await expect(page).toHaveURL(/\/appointments$/);
  await expect(page.getByText('Booked!')).toBeVisible();
  const upcoming = page.locator('section', {
    has: page.getByRole('heading', { name: 'Upcoming' }),
  });
  await expect(upcoming.getByText(time)).toBeVisible();

  await upcoming.getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.getByText('Appointment cancelled.')).toBeVisible();
});

test('a slot held by one patient shows as taken to another', async ({ browser }) => {
  const a = await browser.newPage();
  await logIn(a, ACCOUNTS.patient);
  const slot = await firstFreeSlot(a);
  const time = (await slot.textContent())!.trim();
  await slot.click();
  await expect(a.getByText('Held for you')).toBeVisible();
  const url = a.url();

  const b = await browser.newPage();
  await logIn(b, ACCOUNTS.patient2);
  await b.goto(url);
  // Exactly the slot A holds is greyed out for B.
  await expect(b.getByRole('button', { name: time, exact: true })).toBeDisabled();

  await a.getByRole('button', { name: 'Let it go' }).click();
  await b.reload();
  await expect(b.getByRole('button', { name: time, exact: true })).toBeEnabled();
});

test('signup validates the form before sending it', async ({ page }) => {
  await page.goto('/signup');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Password must be at least 8 characters')).toBeVisible();
});
