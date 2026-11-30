import { expect, test } from '@playwright/test';
import de from '../messages/de.json' with { type: 'json' };
import en from '../messages/en.json' with { type: 'json' };
import ja from '../messages/ja.json' with { type: 'json' };
import zhHans from '../messages/zh-Hans.json' with { type: 'json' };
import zhHant from '../messages/zh-Hant.json' with { type: 'json' };

const STORAGE_KEY = 'test.environment.notice.dismissed.v1';
const OFFICIAL_URL = 'https://morsewell.com';
const labels = { en, de, ja, 'zh-Hans': zhHans, 'zh-Hant': zhHant } as const;

test.use({
  viewport: { width: 390, height: 844 },
  screen: { width: 390, height: 844 },
  hasTouch: true,
  colorScheme: 'light'
});

test('first visit shows an accessible test-site dialog without redirecting', async ({ page }) => {
  await page.goto('/en');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const heading = page.getByRole('heading', { name: en.test_notice_title });
  await expect(heading).toBeFocused();
  await expect(dialog).toContainText(en.test_notice_message);
  const primary = dialog.getByRole('link', { name: 'Go to morsewell.com' });
  await expect(primary).toHaveAttribute('href', OFFICIAL_URL);
  await expect(dialog.getByRole('button', { name: en.test_notice_continue })).toBeVisible();
  await expect(page.locator('[data-test-environment="indicator"]')).toHaveCount(0);
  // Opening the notice never redirects; the URL only changes on an explicit action.
  await expect(page).toHaveURL(/\/en$/);
});

test('Continue testing dismisses for the browser session and leaves an indicator', async ({
  page
}) => {
  await page.goto('/en');
  await page.getByRole('button', { name: en.test_notice_continue }).click();
  const indicator = page.locator('[data-test-environment="indicator"]');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(indicator).toBeVisible();
  await expect(indicator).toContainText(en.test_notice_indicator);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), STORAGE_KEY)).toBe('1');

  await page.reload();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(indicator).toBeVisible();
  await expect(indicator).toContainText(en.test_notice_indicator);
});

test('a new browser session shows the notice again', async ({ page }) => {
  await page.goto('/en');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('heading', { name: en.test_notice_title })).toBeVisible();
});

for (const [locale, messages] of Object.entries(labels)) {
  test(`localizes the dialog and indicator in ${locale}`, async ({ page }) => {
    await page.goto(`/${locale}`);
    await expect(page.getByRole('heading', { name: messages.test_notice_title })).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText(messages.test_notice_message);
    await page.getByRole('button', { name: messages.test_notice_continue }).click();
    const indicator = page.locator('[data-test-environment="indicator"]');
    await expect(indicator).toContainText(messages.test_notice_indicator);
    await expect(indicator).toHaveAttribute('aria-label', messages.test_notice_indicator_label);
  });
}

test('stays usable on a 320px dark warm-palette screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => {
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('palette', 'warm');
  });
  await page.goto('/en');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  await expect(dialog.getByRole('button', { name: en.test_notice_continue })).toBeVisible();
  await dialog.getByRole('button', { name: en.test_notice_continue }).click();
  await expect(page.locator('[data-test-environment="indicator"]')).toBeVisible();
});
