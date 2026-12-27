import { expect, test } from '@playwright/test';
import { installDeterministicAudioClock } from './audio-clock';

test.use({ hasTouch: true });
for (const theme of ['light', 'dark'] as const)
  for (const width of [1280, 1440, 320, 375, 390, 768]) {
    test(`landing hierarchy at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/en');
      const banner = page.locator('.migration-banner');
      await expect(banner.getByRole('heading')).toHaveText('Used OpenCW before?');
      await expect(
        banner.getByRole('link', { name: 'Recover history', exact: true })
      ).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(
        'Learn the code. Communicate well.'
      );
      await expect(page.locator('.welcome-lede')).toHaveText(
        'Listen to K and M in Morse code. Then type the letter you hear.'
      );
      const start = page.getByRole('link', { name: 'Start your first lesson', exact: true });
      await expect(start).toHaveAttribute('href', '/en/morse/learn/session?step=1');
      await expect(
        page.getByRole('link', { name: 'Already know Morse? Practice' })
      ).toHaveAttribute('href', '/en/morse/practice');
      const preview = page.getByRole('region', { name: 'How the lessons build' });
      const rows = preview.getByRole('list').getByRole('listitem');
      await expect(rows.locator('strong')).toHaveText(['Lesson 1', 'Lesson 2', 'Lesson 3']);
      await expect(rows.locator('span')).toHaveText(['Start with K and M.', 'Add R.', 'Add S.']);
      await expect(rows.getByRole('button')).toHaveText([
        'K',
        'M',
        'K',
        'M',
        'R',
        'K',
        'M',
        'R',
        'S'
      ]);
      const footer = page.getByRole('contentinfo');
      await expect(page.locator('.welcome').getByRole('link', { name: 'Sign in' })).toHaveCount(0);
      if (width < 960) await expect(footer).toBeHidden();
      else {
        await expect(footer).toBeVisible();
        await expect(
          footer.getByRole('navigation', { name: 'Explore' }).getByRole('link')
        ).toHaveText(['Learn', 'Practice', 'Progress', 'Forum']);
        await expect(
          footer.getByRole('navigation', { name: 'Morsewell' }).getByRole('link')
        ).toHaveText(['About', 'Resources & settings', 'Privacy policy', 'GitHub']);
        const languages = footer.getByRole('group', { name: 'Language' });
        await expect(languages.getByRole('button')).toHaveText([
          'English',
          'Deutsch',
          '日本語',
          '简体中文',
          '繁體中文'
        ]);
      }
      const mobileMenu = page.locator('.navbar-mobile button');
      if (width < 960) {
        await expect(mobileMenu).toBeVisible();
        expect((await page.locator('.navbar').boundingBox())!.height).toBeLessThanOrEqual(65);
        await expect(page.locator('.bottom-nav')).toBeHidden();
      } else {
        await expect(mobileMenu).toBeHidden();
        await expect(page.locator('.navbar-links a')).toHaveText([
          'Learn',
          'Practice',
          'Progress',
          'Forum'
        ]);
      }
      if (width === 390) {
        const cta = await start.boundingBox();
        expect(cta!.y + cta!.height).toBeLessThanOrEqual(844);
        expect(
          (await page.locator('.welcome-art img').boundingBox())!.width
        ).toBeGreaterThanOrEqual(270);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
        false
      );
      await page.evaluate(() => window.scrollBy(0, innerHeight / 2));
      await expect(preview.getByRole('heading', { level: 2 })).toBeInViewport({ ratio: 1 });
    });
  }

for (const [name, path, heading] of [
  ['Start your first lesson', '/en/morse/learn/session?step=1', /^Meet [KM]$/],
  ['Already know Morse? Practice', '/en/morse/practice', 'Practice']
] as const) {
  test(`the landing link “${name}” opens its activity`, async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(path);
    await expect(page.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
  });
}

for (const theme of ['light', 'dark'] as const)
  for (const width of [320, 375, 390])
    for (const signedIn of [false, true]) {
      test(`${width}px ${theme} menus for ${signedIn ? 'an account' : 'a guest'}`, async ({
        page,
        browserName
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.emulateMedia({ colorScheme: theme });
        const username = 'MorseOperatorWithAVeryLongUsername';
        if (signedIn) {
          await page.addInitScript((username) => {
            const payload = btoa(
              JSON.stringify({
                sub: '01900000-0000-7000-8000-000000000001',
                exp: Date.now() / 1000 + 3600
              })
            );
            localStorage.setItem('access_token', `fixture.${payload}.fixture`);
            localStorage.setItem('username', username);
          }, username);
          await page.route('**/v1/**', (route) => route.fulfill({ status: 503, body: '{}' }));
        }
        await page.goto('/en');
        if (signedIn) {
          await expect(page).toHaveURL(/\/en\/morse\/learn$/);
          await expect(page.getByRole('heading', { name: 'Learn', level: 1 })).toBeVisible();
          await expect(page.getByRole('contentinfo')).toBeHidden();
          await expect(page.locator('.navbar')).toBeHidden();
          const tabs = page.locator('.bottom-nav');
          await expect(tabs.getByRole('link', { name: 'Learn' })).toHaveAttribute(
            'aria-current',
            'page'
          );
          await tabs.getByRole('link', { name: 'More' }).tap();
          await expect(
            page.locator('main').getByRole('link', { name: 'Learn', exact: true })
          ).toHaveCount(0);
          await expect(
            page.locator('main').getByRole('link', { name: 'Morse table', exact: true })
          ).toBeVisible();
          await expect(page.getByRole('button', { name: 'Logout' })).toBeVisible();
          await page.locator('main').getByRole('link', { name: 'Profile', exact: true }).tap();
          await expect(page).toHaveURL(/\/en\/profile$/);
          return;
        }
        const product = page
          .locator('.navbar-mobile')
          .getByRole('button', { name: 'Menu', exact: true });
        const account = page
          .locator('.navbar-account')
          .getByRole('button', { name: 'Guest', exact: true });
        const themeButton = page.getByRole('button', { name: /^Theme is / });
        await expect(account).toBeVisible();
        await expect(account.locator('.nav-chevron')).toBeVisible();
        await expect(product.locator('.nav-chevron')).toBeHidden();
        await expect(product).toHaveText('');
        const accountBox = await account.boundingBox();
        const themeBox = await themeButton.boundingBox();
        const productBox = await product.boundingBox();
        for (const target of [accountBox!, themeBox!, productBox!]) {
          expect(target.width).toBeGreaterThanOrEqual(44);
          expect(target.height).toBeGreaterThanOrEqual(44);
        }
        expect(themeBox!.x - accountBox!.x - accountBox!.width).toBeGreaterThanOrEqual(8);
        expect(productBox!.x - themeBox!.x - themeBox!.width).toBeGreaterThanOrEqual(8);
        expect(productBox!.x + productBox!.width).toBeCloseTo(width - 16, 0);
        const userIcon = (await account.locator('svg').first().boundingBox())!;
        const userCenter = userIcon.x + userIcon.width / 2;
        const themeCenter = themeBox!.x + themeBox!.width / 2;
        const menuCenter = productBox!.x + productBox!.width / 2;
        expect(themeCenter - userCenter).toBeCloseTo(menuCenter - themeCenter, 0);
        await account.focus();
        // macOS Safari uses Option-Tab when full keyboard navigation is disabled.
        const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
        await page.keyboard.press(tab);
        await expect(themeButton).toBeFocused();
        await page.keyboard.press(tab);
        await expect(product).toBeFocused();
        await product.tap();
        const menu = page.getByRole('menu', { name: 'Menu', exact: true });
        await expect(menu.getByRole('menuitem')).toHaveText([
          'Learn',
          'Practice',
          'Progress',
          'Forum'
        ]);
        const box = await menu.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        await page.keyboard.press('Escape');
        await product.focus();
        await page.keyboard.press('Enter');
        await expect(menu.getByRole('menuitem', { name: 'Learn', exact: true })).toBeFocused();
        await page.keyboard.press('End');
        await expect(menu.getByRole('menuitem', { name: 'Forum', exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(product).toBeFocused();
        await product.tap();
        await menu.getByRole('menuitem', { name: 'Practice', exact: true }).tap();
        await expect(page).toHaveURL(/\/en\/morse\/practice$/);
        await expect(product).toHaveCount(0);
        await expect(page.locator('.bottom-nav')).toBeVisible();
        await expect(page.locator('.navbar')).toBeHidden();
        await page.locator('.bottom-nav').getByRole('link', { name: 'More' }).tap();
        await expect(page.getByRole('link', { name: 'Login', exact: true })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Register', exact: true })).toBeVisible();
        await page.locator('main').getByRole('link', { name: 'Settings', exact: true }).tap();
        const directory = page.getByRole('navigation', { name: 'Settings', exact: true });
        await directory.getByRole('link', { name: 'Appearance & language', exact: true }).tap();
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
          false
        );
      });
    }

test('a tap over the lesson link only dismisses the mobile menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en', { waitUntil: 'networkidle' });
  const link = page.locator('.warmup a');
  await link.evaluate((a) =>
    window.scrollBy({ top: a.getBoundingClientRect().top - 580, behavior: 'instant' })
  );
  const box = (await link.boundingBox())!;
  const trigger = page.getByRole('button', { name: 'Menu', exact: true });
  await trigger.tap();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page).toHaveURL(/\/en$/);
});

test('mobile dropdowns clear the header and fit a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 320 });
  await page.goto('/en', { waitUntil: 'networkidle' });
  const header = page.locator('.navbar');
  const bar = (await header.boundingBox())!;
  for (const name of ['Guest', 'Menu']) {
    const trigger = header.getByRole('button', { name, exact: true });
    await trigger.press('Enter');
    const menu = header.getByRole('menu', { name, exact: true });
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.y - (bar.y + bar.height)).toBeGreaterThanOrEqual(8);
    expect(box.y + box.height).toBeLessThanOrEqual(320);
    await page.keyboard.press('End');
    const items = menu.getByRole('menuitem');
    await expect(items.last()).toBeFocused();
    await expect(items.last()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Home');
    await expect(items.first()).toBeFocused();
    await expect(items.first()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  }
});

test('footer controls share rows when translated links wrap', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 844 });
  await page.goto('/de');
  await expect(page.locator('.migration-banner')).toBeVisible();
  const footer = page.getByRole('contentinfo');
  const columns = footer.getByRole('navigation');
  const explore = columns.first().getByRole('link');
  const project = columns.last();
  const rowItems = await project.getByRole('link').all();
  await expect(explore).toHaveCount(4);
  expect(rowItems).toHaveLength(4);
  for (const [row, item] of rowItems.entries()) {
    const left = await explore.nth(row).boundingBox();
    const right = await item.boundingBox();
    expect(Math.abs(left!.y + left!.height / 2 - (right!.y + right!.height / 2))).toBeLessThan(1);
  }
});

test('Home footer is reachable after the lesson preview', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.goto('/en');
  await expect(page.locator('.migration-banner')).toBeVisible();
  const footer = page.getByRole('contentinfo');
  const preview = page.locator('.lesson-preview');
  expect((await footer.boundingBox())!.y).toBeGreaterThanOrEqual(
    (await preview.boundingBox())!.y + (await preview.boundingBox())!.height
  );
  await page.keyboard.press('End');
  // At the document end, scroll offsets round to a pixel while the footer can end on a fraction.
  await expect(footer).toBeInViewport({ ratio: 0.99 });
  const choices = footer.getByRole('group', { name: 'Language' });
  await expect(choices).toBeInViewport({ ratio: 1 });
  const columns = footer.getByRole('navigation');
  for (const column of await columns.all()) {
    const box = (await column.boundingBox())!;
    expect((await choices.boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
  }
  await page.keyboard.press('Home');
  await expect(page.locator('.welcome-hero')).toBeInViewport();
});

test('footer language choices persist and the lesson button fits in every locale', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/en');
  // The announcement mounts client-side, so it also confirms hydration before input.
  await expect(page.locator('.migration-banner')).toBeVisible();
  const languages = page.getByRole('contentinfo').getByRole('group');
  for (const [locale, name] of [
    ['de', 'Deutsch'],
    ['ja', '日本語'],
    ['zh-Hans', '简体中文'],
    ['zh-Hant', '繁體中文'],
    ['en', 'English']
  ]) {
    const option = languages.getByRole('button', { name, exact: true });
    await option.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/${locale}$`));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await page.reload();
    await expect(page.locator('.migration-banner')).toBeVisible();
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    await expect(languages.getByRole('button', { pressed: true })).toHaveCount(1);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expect(page.locator('.welcome-actions .btn-cta')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
      false
    );
  }
});

test('guest can sample a lesson and try unscored recognition before entering lesson one', async ({
  page,
  browserName
}) => {
  // Headless Linux Firefox can leave the oscillator waiting on a missing audio device.
  if (browserName === 'firefox' && process.platform === 'linux') {
    await installDeterministicAudioClock(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en', { waitUntil: 'networkidle' });
  const sample = page.getByRole('button', { name: 'Hear R' }).first();
  await sample.tap();
  await expect(sample).toHaveClass(/playing/);
  await expect(sample).not.toHaveClass(/playing/);
  const warmup = page.getByRole('region', { name: 'What did you hear?' });
  const k = warmup.getByRole('button', { name: 'K', exact: true });
  await expect(k).toBeDisabled();
  await warmup.getByRole('button', { name: 'Play sound' }).tap();
  await expect(k).toBeEnabled();
  await page.keyboard.press('Space');
  await expect(k).toBeDisabled();
  await expect(k).toBeEnabled();
  await page.keyboard.press('k');
  await expect(warmup.getByRole('status')).toHaveText(/^(Correct · K|That was M\.)$/);
  const next = warmup.getByRole('button', { name: 'Play next sound' });
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(k).toBeEnabled();
  await k.tap();
  await expect(next).toBeFocused();
  const { origins } = await page.context().storageState({ indexedDB: true });
  // Playwright omits opt-in IndexedDB data from the default origin type.
  type Database = { stores: { name: string; records: unknown[] }[] };
  const stores = origins
    .flatMap((origin) => ('indexedDB' in origin ? (origin.indexedDB as Database[]) : []))
    .flatMap((db) => db.stores);
  for (const name of ['records', 'outbox', 'owned_sessions', 'owned_attempts', 'owned_mastery']) {
    expect(stores.find((store) => store.name === name)?.records, name).toEqual([]);
  }
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page).toHaveURL(/\/en$/);
  await expect(page.locator('.welcome')).toBeVisible();
  await warmup.getByRole('link', { name: 'Start lesson 1' }).tap();
  await expect(page.getByRole('heading', { name: 'Meet K' })).toBeVisible();
});

test('guest sections follow desktop height and size to content on phones', async ({ page }) => {
  await page.goto('/en', { waitUntil: 'networkidle' });
  const sections = page.locator('.welcome > section');
  const heights = () =>
    sections.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  for (const [width, height] of [
    [1024, 640],
    [1440, 900],
    [1920, 1080]
  ]) {
    await page.setViewportSize({ width, height });
    const available = height - (await page.locator('.navbar').boundingBox())!.height;
    for (const size of await heights()) {
      expect(size).toBeGreaterThan(available * 0.85);
      expect(size).toBeLessThanOrEqual(available);
    }
  }
  await page.setViewportSize({ width: 390, height: 740 });
  const phone = await heights();
  await page.setViewportSize({ width: 390, height: 930 });
  expect(await heights()).toEqual(phone);
});
