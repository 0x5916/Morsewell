import { expect, test } from '@playwright/test';
import { resetAcceptance } from './helpers';

test.describe('Morsewell migration data guidance', () => {
  test.describe('phone Lessons', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('puts the guided lesson first and leaves the optional check available without trailing banner', async ({
      page
    }) => {
      await resetAcceptance(page, 'Returning learner / populated history', /\/en$/);
      await page.goto('/en/morse/learn');
      await expect(page.locator('.migration-banner')).toHaveCount(0);
      const recommendation = page.getByRole('button', { name: 'Start lesson 2', exact: true });
      await expect(recommendation).toBeInViewport({ ratio: 1 });
      const tabs = await page.locator('nav.bottom-nav').boundingBox();
      const action = await recommendation.boundingBox();
      expect(tabs).toBeTruthy();
      expect(action).toBeTruthy();
      expect(action!.y + action!.height).toBeLessThanOrEqual(tabs!.y);
      expect(await page.evaluate(() => scrollY)).toBe(0);
      const checkDisclosure = page.locator('details.optional-check-disclosure');
      await expect(checkDisclosure).toHaveJSProperty('open', false);
      await checkDisclosure.locator(':scope > summary').tap();
      await expect(page.getByRole('link', { name: 'Start first-listen check' })).toHaveClass(
        /btn-ghost/
      );
      await checkDisclosure.locator(':scope > summary').tap();
      // A coordinate tap cannot scroll the target into view like locator.tap() can.
      await page.touchscreen.tap(action!.x + action!.width / 2, action!.y + action!.height / 2);
      await expect(page).toHaveURL(
        (url) => url.pathname === '/en/morse/learn/session' && url.searchParams.get('step') === '2'
      );
    });

    test('keeps the new guest sync guidance on Home and opens device recovery', async ({
      page
    }) => {
      await resetAcceptance(page, 'New learner / empty history', /\/en$/);
      const banner = page.locator('.migration-banner[role="status"]');
      await expect(banner.getByRole('link', { name: 'Create account', exact: true })).toBeVisible();
      await banner.getByRole('link', { name: 'Recover history', exact: true }).tap();
      await expect(page).toHaveURL(/\/en\/settings#device-recovery$/);
      await expect(
        page.getByRole('heading', { name: 'Recover history from the previous site' })
      ).toBeVisible();
      await page.goto('/en/morse/learn');
      await expect(page.getByRole('button', { name: 'Start lesson 1' })).toBeVisible();
      await expect(page.locator('.migration-banner')).toHaveCount(0);
      await expect(page.locator('.lessons-page a[href="/en/register"]')).toHaveCount(0);
    });
  });

  test('keeps guest recovery compact below learning content, clear of mobile tabs, and remembers dismissal across tabs', async ({
    page
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await resetAcceptance(page, 'Returning learner / populated history', /\/en$/);
    const banner = page.locator('.migration-banner[role="status"]');
    await expect(banner).toBeVisible();
    await expect(banner.locator('details')).toHaveCount(0);
    const followsContent = await banner.evaluate((notice) =>
      Boolean(
        document.querySelector('.home-dashboard')!.compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING
      )
    );
    expect(followsContent).toBe(true);
    const bannerBox = (await banner.boundingBox())!;
    const tabsBox = (await page.locator('nav.bottom-nav').boundingBox())!;
    expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(tabsBox.y);
    for (const link of await banner.getByRole('link').all()) {
      const box = (await link.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(43.99);
    }
    await banner.getByRole('button', { name: 'Dismiss announcement' }).click();
    const secondTab = await page.context().newPage();
    await secondTab.goto('/en');
    await expect(secondTab.locator('.home-dashboard')).toBeVisible();
    await expect(secondTab.locator('.migration-banner')).toHaveCount(0);
  });

  test('recommends the saved passage while keeping guest import help in Settings Sync & storage', async ({
    page
  }) => {
    await resetAcceptance(page, 'Guest with saved unfinished practice', /\/en$/);
    const banner = page.locator('.migration-banner[role="status"]');
    await expect(banner).toBeVisible();
    await expect(banner.locator('details')).toHaveCount(0);
    await page.goto('/en/settings#sync-storage');
    const syncSection = page.locator('#sync-storage');
    await expect(syncSection.getByText(/before importing its history/)).toBeHidden();
    await syncSection.getByText('How to sync your history', { exact: true }).click();
    await expect(syncSection.getByText(/before importing its history/)).toBeVisible();
    await page.goto('/en');
    await page.getByRole('link', { name: 'Continue saved passage', exact: true }).click();
    await expect(page).toHaveURL(/practice\?resume=copy/);
    await expect(page.getByRole('button', { name: 'Continue saved passage' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Play passage' }).click();
    await expect(page.getByRole('textbox', { name: 'Your copy' })).toBeVisible();
    await expect(page.locator('.migration-banner')).toHaveCount(0);
  });

  test('warns signed-in users about unsynchronized progress and offers retry/help', async ({
    page
  }) => {
    await resetAcceptance(page, 'Synthetic account / pending sync', /\/en\/settings$/);
    await page.goto('/en/about');

    const banner = page.locator('.migration-banner[role="alert"]');
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('aria-live', 'assertive');
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toBeVisible();
    const alertBox = await banner.boundingBox();
    const titleBox = await heading.boundingBox();
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(titleBox!.y);
    await expect(banner).toContainText(
      /Your progress is waiting to sync|Some progress could not sync/
    );
    const retry = banner.getByRole('button', { name: 'Retry sync' });
    await expect(retry).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(banner).toContainText(
      /do not clear site data|before moving or clearing browser data/
    );
    await expect(banner.getByRole('link', { name: 'Sync & storage' })).toHaveAttribute(
      'href',
      '/en/settings#sync-storage'
    );
  });
});
