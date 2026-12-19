import { expect, test } from '@playwright/test';
import { release } from '../scripts/release';
import { resetToHome } from './helpers';

test.use({ storageState: { cookies: [], origins: [] }, serviceWorkers: 'block' });

test('legacy local activity gets one announcement and dismissal persists', async ({ page }) => {
  await resetToHome(page, 'Returning learner / populated history');
  const modal = page.getByRole('dialog', { name: 'What’s new' });
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('morsewell.whats-new'))).toBe(release);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(modal).toHaveCount(0);
});

test('empty history does not get an automatic announcement', async ({ page }) => {
  await resetToHome(page);
  await expect(page.getByRole('dialog', { name: 'What’s new' })).toHaveCount(0);
});

test('a saved unfinished session suppresses the automatic announcement', async ({ page }) => {
  await resetToHome(page, 'Guest with saved unfinished practice');
  await expect(page.getByRole('dialog', { name: 'What’s new' })).toHaveCount(0);
});
