import { expect, test } from '@playwright/test';

const STORAGE_KEY = 'test.environment.notice.dismissed.v1';

// The default acceptance build has PUBLIC_TEST_ENVIRONMENT unset (the production
// default), so no notice or indicator may ever render from it.
test('the default build never shows the test-environment notice', async ({ page }) => {
  await page.goto('/en');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-test-environment]')).toHaveCount(0);
  await expect(page.getByText("You're on the test site")).toHaveCount(0);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), STORAGE_KEY)).toBeNull();
});
