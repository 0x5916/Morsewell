import { expect, test } from '@playwright/test';

test('the full footer uses the same type and row sizes on desktop widths', async ({ page }) => {
  await page.goto('/en');
  const footer = page.getByRole('contentinfo');
  const link = footer.getByRole('link', { name: 'Learn', exact: true });
  const language = footer.getByRole('button', { name: 'English', exact: true });
  for (const width of [960, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const item of [link, language]) {
      await expect(item).toHaveCSS('font-size', '14px');
      await expect(item).toHaveCSS('min-height', '32px');
    }
  }
});

test('bottom destinations keep their full localized labels and clear the page at 200% text', async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  for (const locale of ['en', 'de', 'ja', 'zh-Hans', 'zh-Hant']) {
    await page.goto(`/${locale}/morse/learn`);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const tabs = page.locator('.bottom-nav');
    const links = tabs.getByRole('link');
    await expect(links).toHaveCount(4);
    const labels = await links.locator('.bottom-nav-label').evaluateAll((spans) =>
      spans.map((span) => {
        const range = document.createRange();
        range.selectNodeContents(span);
        const bounds = range.getBoundingClientRect();
        const target = span.closest('a')!.getBoundingClientRect();
        return {
          lines: range.getClientRects().length,
          fits: bounds.left >= target.left && bounds.right <= target.right,
          height: target.height
        };
      })
    );
    for (const label of labels) {
      expect(label.lines, locale).toBe(1);
      expect(label.fits, locale).toBe(true);
      expect(label.height, locale).toBeGreaterThanOrEqual(44);
    }
    const bar = await tabs.boundingBox();
    const clearance = await page
      .locator('#main-content')
      .evaluate((main) => parseFloat(getComputedStyle(main).paddingBottom));
    expect(clearance).toBeGreaterThanOrEqual(bar!.height);
    await links.nth(2).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/morse/progress$`));
  }
});

test('desktop account and theme controls have separate hit targets at 200% text', async ({
  page
}) => {
  await page.goto('/de/morse/progress');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const account = page.locator('.navbar-account button');
  const accountIcon = account.locator('svg').first();
  const theme = page.locator('.theme-icon-btn');
  for (const width of [960, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const [userBox, iconBox, themeBox] = await Promise.all(
      [account, accountIcon, theme].map((control) => control.boundingBox())
    );
    if (!userBox || !iconBox || !themeBox) throw new Error('Missing header control');
    expect(iconBox.x + iconBox.width).toBeLessThanOrEqual(userBox.x + userBox.width);
    expect(userBox.x + userBox.width + 8).toBeLessThanOrEqual(themeBox.x);
    await page.mouse.click(iconBox.x + iconBox.width / 2, iconBox.y + iconBox.height / 2);
    await expect(account).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(account).toHaveAttribute('aria-expanded', 'false');
  }
});

test('Home header and the About email stay usable at 320px with 200% text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/en');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const account = page.locator('.navbar-account .navbar-user-btn');
  const theme = page.locator('.theme-icon-btn');
  const [accountBox, themeBox] = await Promise.all([account.boundingBox(), theme.boundingBox()]);
  if (!accountBox || !themeBox) throw new Error('Missing header control');
  expect(
    accountBox.x + accountBox.width <= themeBox.x ||
      themeBox.x + themeBox.width <= accountBox.x ||
      accountBox.y + accountBox.height <= themeBox.y ||
      themeBox.y + themeBox.height <= accountBox.y
  ).toBe(true);
  expect(themeBox.x + themeBox.width).toBeLessThanOrEqual(320);
  expect(
    await account.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit !== null && element.contains(hit);
    })
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.goto('/en/about');
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  const email = page.locator('a[href="mailto:contact@morsewell.com"]');
  const fragments = await email.evaluate((element) =>
    Array.from(element.getClientRects(), (rect) => ({ left: rect.left, right: rect.right }))
  );
  expect(fragments.length).toBeGreaterThan(0);
  for (const rect of fragments) {
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('release metadata is quiet and sits at the end of the footer and Settings', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/en');
  const footer = page.getByRole('contentinfo');
  const footerMeta = footer.locator('.footer-meta .release-info');
  await expect(footerMeta).toBeVisible();
  await expect(footer.locator('.project .release-info')).toHaveCount(0);
  const [languageBox, metaBox] = await Promise.all([
    footer.locator('.footer-language').boundingBox(),
    footerMeta.boundingBox()
  ]);
  expect(metaBox!.y).toBeGreaterThanOrEqual(languageBox!.y + languageBox!.height);
  await expect(footerMeta.locator('.release-version')).toHaveCSS('font-size', '12px');

  await page.goto('/en/settings');
  const settingsRelease = page.locator('.settings-layout > .settings-release');
  await expect(settingsRelease).toBeVisible();
  await expect(settingsRelease.locator('.release-version')).toHaveCSS('font-size', '12px');
  const isLast = await settingsRelease.evaluate(
    (element) => element === element.parentElement?.lastElementChild
  );
  expect(isLast).toBe(true);
});

const internalRoutes = [
  '/login',
  '/register',
  '/morse/learn',
  '/morse/practice',
  '/morse/progress',
  '/forum',
  '/settings'
];
for (const theme of ['light', 'dark'] as const)
  for (const width of [320, 375, 390, 768, 1280, 1440]) {
    test(`${width}px ${theme} internal navigation and footer variants`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      for (const path of internalRoutes) {
        await page.goto(`/en${path}`, { waitUntil: 'networkidle' });
        await expect(page.locator('.navbar-mobile')).toHaveCount(0);
        await expect(page.locator('.site-footer--full')).toHaveCount(0);
        const footer = page.locator('.site-footer--minimal');
        if (width < 960) {
          await expect(page.locator('.navbar')).toBeHidden();
          await expect(footer).toBeHidden();
          const bottom = page.locator('.bottom-nav');
          await expect(bottom).toBeVisible();
          await expect(bottom.getByRole('link')).toHaveText([
            'Learn',
            'Practice',
            'Progress',
            'More'
          ]);
          await page.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
          );
          // Routes can end with an unmounted/hidden dialog shell. Measure rendered content.
          const contentBottom = await page.locator('main').evaluate((main) =>
            Math.max(
              ...Array.from(main.querySelectorAll('*'))
                .filter((element) =>
                  element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
                )
                .map((element) => element.getBoundingClientRect())
                .filter((rect) => rect.width > 0 && rect.height > 0)
                .map((rect) => rect.bottom)
            )
          );
          const bar = await bottom.boundingBox();
          expect(contentBottom, `${path} content clears bottom bar`).toBeLessThanOrEqual(
            bar!.y + 1
          );
        } else {
          await expect(page.locator('.navbar-brand')).toBeVisible();
          await expect(footer).toBeVisible();
          await expect(footer.getByRole('link')).toHaveText(['Morse table', 'About', 'GitHub']);
          await expect(footer).not.toContainText('Learn Morse code the smart way');
          await expect(page.locator('.bottom-nav')).toBeHidden();
          if (path === '/login') {
            const box = await footer.boundingBox();
            expect(box!.y + box!.height).toBeGreaterThanOrEqual(899);
          }
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          path
        ).toBe(false);
      }
    });
  }

test('localized Home routes update the shell during client navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const locale of ['en', 'de', 'ja', 'zh-Hans', 'zh-Hant']) {
    await page.goto(`/${locale}`, { waitUntil: 'networkidle' });
    await expect(page.locator('.navbar-mobile button')).toBeVisible();
    await expect(page.locator('.bottom-nav')).toBeHidden();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.locator('.site-footer--minimal')).toBeHidden();
    await page.locator('.welcome a[href$="/morse/practice"]').click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/morse/practice$`));
    await expect(page.locator('.navbar-mobile')).toHaveCount(0);
    await expect(page.locator('.site-footer--full')).toHaveCount(0);
    const learn = page.locator(`.bottom-nav a[href="/${locale}/morse/learn"]`);
    await expect(learn).toBeVisible();
    await learn.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/morse/learn$`));
    await expect(learn).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.bottom-nav')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeHidden();
    await page.evaluate(() => {
      localStorage.removeItem('morsewell.training-started');
      localStorage.removeItem('morsewell.home-history-hint');
    });
  }
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(page.locator('.navbar-mobile button')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
  await expect(page.locator('.site-footer--minimal')).toBeHidden();
});

test('internal More navigation reaches Morse table, Forum and account settings without duplicating Learn', async ({
  page
}) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await page.goto('/en/morse/practice', { waitUntil: 'networkidle' });
  await page.locator('.bottom-nav').getByRole('link', { name: 'More', exact: true }).click();
  await expect(page.locator('main').getByRole('link', { name: 'Learn', exact: true })).toHaveCount(
    0
  );
  for (const [label, path] of [
    ['Morse table', '/morse'],
    ['Forum', '/forum'],
    ['Settings', '/settings']
  ]) {
    await page.locator('.bottom-nav').getByRole('link', { name: 'More', exact: true }).click();
    await page.locator('main').getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/en${path}$`));
    await expect(page.locator('.navbar-mobile')).toHaveCount(0);
    await expect(page.locator('.bottom-nav')).toBeVisible();
  }
});

test('guided sessions keep their own controls without shared navigation or footer', async ({
  page
}) => {
  await page.goto('/en/morse/learn/session?step=1', { waitUntil: 'networkidle' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.navbar, .site-footer, .bottom-nav')).toHaveCount(0);
  }
});

test('resizing across 960px closes a landing menu whose trigger is hidden', async ({ page }) => {
  await page.setViewportSize({ width: 959, height: 844 });
  await page.goto('/en');
  await expect(page.locator('.migration-banner')).toBeVisible();
  const trigger = page.locator('.navbar-mobile button');
  await trigger.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Learn' })).toBeFocused();
  await page.setViewportSize({ width: 960, height: 844 });
  await expect(page.locator('.navbar-desktop')).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 959, height: 844 });
  await expect(trigger).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('mobile Settings keeps release notes and language available', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en');
  await expect(page.locator('.migration-banner')).toBeVisible();
  await page.locator('.navbar-account button').click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  await expect(page.getByRole('contentinfo')).toBeHidden();
  await page
    .getByRole('navigation', { name: 'Settings', exact: true })
    .getByRole('link', { name: 'Appearance & language', exact: true })
    .click();
  const releaseInfo = page.locator('.settings-release');
  await expect(releaseInfo.locator('.release-version')).toContainText('v');
  const release = releaseInfo.getByRole('button', { name: /What’s new/ });
  await expect(release).toContainText('What’s new');
  await release.click();
  await expect(page.getByRole('dialog', { name: 'What’s new' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Language' }).selectOption('de');
  await expect(page).toHaveURL(/\/de\/settings(?:#preferences)?$/);
});

test('German Settings, More, and Practice reflow without clipping at 320px and 200% text', async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const textFitsViewport = (selector: string) =>
    page.locator(selector).evaluateAll((elements) =>
      elements.map((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const textRight = Math.max(
          ...Array.from(range.getClientRects(), (rect) => rect.right),
          element.getBoundingClientRect().right
        );
        return {
          text: element.textContent?.trim() ?? '',
          textRight,
          overflow: element.scrollWidth - element.clientWidth
        };
      })
    );

  await page.goto('/de/settings', { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  for (const item of await textFitsViewport('h1.page-title')) {
    expect(item.textRight, item.text).toBeLessThanOrEqual(320.5);
    expect(item.overflow, item.text).toBeLessThanOrEqual(1);
  }
  for (const row of await page.locator('.section-links a').all()) {
    const [rowBox, chevronBox] = await Promise.all([
      row.boundingBox(),
      row.locator('svg').boundingBox()
    ]);
    expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(320.5);
    expect(chevronBox!.x + chevronBox!.width).toBeLessThanOrEqual(320.5);
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }

  await page.goto('/de/more', { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  for (const item of await textFitsViewport('.more-link span')) {
    expect(item.textRight, item.text).toBeLessThanOrEqual(320.5);
    expect(item.overflow, item.text).toBeLessThanOrEqual(1);
  }
  for (const row of await page.locator('.more-link').all()) {
    const chevron = row.locator('svg').last();
    const chevronBox = (await chevron.boundingBox())!;
    expect(chevronBox.x + chevronBox.width).toBeLessThanOrEqual(320.5);
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }

  await page.goto('/de/morse/practice', { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  for (const item of await textFitsViewport('.practice-title h1')) {
    expect(item.textRight, item.text).toBeLessThanOrEqual(320.5);
    expect(item.overflow, item.text).toBeLessThanOrEqual(1);
  }
  const tipBox = (await page.locator('.practice-title .tip-trigger').boundingBox())!;
  expect(tipBox.x).toBeGreaterThanOrEqual(0);
  expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(320.5);
  expect(tipBox.width).toBeGreaterThanOrEqual(44);
  expect(tipBox.height).toBeGreaterThanOrEqual(44);
});
