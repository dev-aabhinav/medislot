import { expect, test } from '@playwright/test';
import { ACCOUNTS, logIn } from './helpers.ts';

test('doctor sees the day view and weekly hours', async ({ page }) => {
  await logIn(page, ACCOUNTS.doctor);
  await expect(page).toHaveURL(/\/doctor$/);
  await expect(page.getByRole('heading', { name: 'My day' })).toBeVisible();
  await page.getByRole('link', { name: 'Weekly hours' }).click();
  await expect(page.getByRole('button', { name: 'Save week' })).toBeVisible();
  // The seeded doctor has hours, so at least one block is listed.
  await expect(page.getByRole('button', { name: 'Remove' }).first()).toBeVisible();
});

test('doctor schedule editor rejects overlapping blocks', async ({ page }) => {
  await logIn(page, ACCOUNTS.doctor);
  await page.goto('/doctor/schedule');
  await page.getByRole('button', { name: 'Add block' }).click();
  await page.getByRole('button', { name: 'Add block' }).click();
  await page.getByRole('button', { name: 'Save week' }).click();
  await expect(page.getByText(/Overlaps another block/).first()).toBeVisible();
});

test('clinic admin sees bookings, doctors and failed jobs', async ({ page }) => {
  await logIn(page, ACCOUNTS.admin);
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: 'Bookings' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Availability cache' })).toBeVisible();
  await page.getByRole('link', { name: 'Doctors' }).click();
  await expect(page.getByText('Dr Meera Iyer')).toBeVisible();
  await page.getByRole('link', { name: 'Failed jobs' }).click();
  await expect(page.getByRole('heading', { name: 'Failed jobs' })).toBeVisible();
});

test('admin form validation catches a bad email', async ({ page }) => {
  await logIn(page, ACCOUNTS.admin);
  await page.goto('/admin/doctors');
  await page.getByRole('button', { name: 'Add a doctor' }).click();
  await page.getByLabel('Email').fill('nope');
  await page.getByRole('button', { name: 'Add doctor' }).click();
  await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
});
