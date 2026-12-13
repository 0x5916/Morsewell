import { expect, test } from '@playwright/test';
import { renderedColor } from './rendered-color';

test('keyboard cycling applies the theme and remembers it on reload', async ({
  page,
  browserName
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/en', { waitUntil: 'networkidle' });
  const theme = page.getByRole('button', { name: /^Theme is / });
  const root = page.locator('html');
  await expect(theme).toHaveAccessibleName('Theme is System. Switch to Light.');
  await expect(theme).toHaveText('System', { useInnerText: true });
  await page.getByRole('button', { name: 'Guest', exact: true }).focus();
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(theme).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(theme).toHaveAccessibleName('Theme is Light. Switch to Dark.');
  await expect(theme).toHaveText('Light', { useInnerText: true });
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(root).toHaveCSS('color-scheme', 'light');
  await page.keyboard.press('Space');
  await expect(theme).toHaveText('Dark', { useInnerText: true });
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');

  await page.reload({ waitUntil: 'networkidle' });
  await expect(theme).toHaveAccessibleName('Theme is Dark. Switch to System.');
  await expect(theme).toHaveText('Dark', { useInnerText: true });
  await theme.press('Enter');
  await expect(theme).toHaveAccessibleName('Theme is System. Switch to Light.');
  await expect(theme).toHaveText('System', { useInnerText: true });
  await expect(root).not.toHaveAttribute('data-theme');
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('color-scheme', 'light');
});

test('the header and Settings theme controls update each other immediately', async ({ page }) => {
  await page.goto('/en/settings', { waitUntil: 'networkidle' });
  const appearance = page.getByRole('group', { name: 'Appearance mode', exact: true });
  const theme = page.getByRole('button', { name: /^Theme is / });
  await appearance.getByRole('radio', { name: 'Dark' }).check();
  await expect(theme).toHaveAccessibleName('Theme is Dark. Switch to System.');
  await theme.click();
  await expect(appearance.getByRole('radio', { name: 'System' })).toBeChecked();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
});

test('selected surfaces follow temperature while Jade checkmarks stay constant', async ({
  page
}) => {
  await page.goto('/en/settings', { waitUntil: 'networkidle' });
  const selected = page.locator('#preferences input:checked + .segmented-item');
  const check = selected.locator('svg');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const light = colorScheme === 'light';
    const gray = light ? 232 : 43;
    const jade = light ? [5, 107, 75] : [73, 220, 160];
    await page.getByRole('button', { name: 'Neutral', exact: true }).click();
    await expect.poll(() => renderedColor(selected)).toEqual([gray, gray, gray]);
    for (const [name, primary] of [
      ['Cool', light ? [24, 34, 48] : [238, 242, 247]],
      ['Warm', light ? [28, 26, 24] : [242, 240, 235]]
    ] as const) {
      await page.getByRole('button', { name, exact: true }).click();
      const [red, , blue] = await renderedColor(selected);
      if (name === 'Cool') expect(blue).toBeGreaterThan(red);
      else expect(red).toBeGreaterThan(blue);
      await expect.poll(() => renderedColor(check, 'color')).toEqual(jade);
      await expect.poll(() => renderedColor(selected, 'color')).toEqual(primary);
      await expect.poll(() => renderedColor(page.locator('body'), 'color')).toEqual(primary);
    }
  }
});

test('temperature presets and keyboard steps persist independently of appearance', async ({
  page,
  browserName
}) => {
  await page.goto('/en/settings', { waitUntil: 'networkidle' });
  const slider = page.getByRole('slider', { name: 'Color temperature' });
  const appearance = page.getByRole('group', { name: 'Appearance mode' });
  await expect(slider).toHaveValue('0');
  await expect(appearance.getByRole('radio', { name: 'System' })).toBeChecked();
  for (const [name, value] of [
    ['Warm', '100'],
    ['Neutral', '0'],
    ['Cool', '-100']
  ]) {
    const preset = page.getByRole('button', { name, exact: true });
    await preset.click();
    await expect(preset).toHaveAttribute('aria-current', 'true');
    await expect(slider).toHaveValue(value);
  }
  await appearance.getByRole('radio', { name: 'Dark' }).check();
  await expect.poll(() => renderedColor(page.locator('body'))).toEqual([16, 21, 28]);
  // Enter the range via keyboard so Firefox applies :focus-visible.
  const previous = browserName === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab';
  for (let i = 0; i < 4; i++) await page.keyboard.press(previous);
  await expect(slider).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('-95');
  await expect(slider).toHaveCSS('outline-width', '2px');
  await expect(page.locator('#preferences .presets [aria-current]')).toHaveCount(0);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(slider).toHaveValue('-95');
  await expect(appearance.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await slider.press('Home');
  await appearance.getByRole('radio', { name: 'System' }).check();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => renderedColor(page.locator('body'))).toEqual([244, 246, 249]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => renderedColor(page.locator('body'))).toEqual([16, 21, 28]);
});

test('drag previews the whole page and only saves on release', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/en/settings', { waitUntil: 'networkidle' });
  const slider = page.getByRole('slider', { name: 'Color temperature' });
  const { x, y, width, height } = (await slider.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 4, y + height / 2, { steps: 10 });
  await expect(slider).toHaveValue('-50');
  expect(await renderedColor(page.locator('body'))).toEqual([17, 20, 23]);
  const stored = () => page.evaluate(() => localStorage.getItem('palette'));
  expect(await stored()).toBeNull();
  await page.mouse.up();
  await expect.poll(stored).toBe('-50');
});

test('restores the canvas and selected Settings options before app hydration', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    localStorage.setItem('palette', 'warm');
    localStorage.setItem('theme', 'light');
  });
  await page.route('**/_app/**/*.js', (route) => route.abort());
  await page.goto('/en/settings');
  expect(await renderedColor(page.locator('body'))).toEqual([247, 246, 243]);
  const slider = page.getByRole('slider', { name: 'Color temperature' });
  await expect(slider).toHaveValue('100');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Warm 100%');
  await expect(page.getByRole('button', { name: 'Warm', exact: true })).toHaveAttribute(
    'aria-current',
    'true'
  );
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();
});

for (const [locale, stored, value, description] of [
  ['en', 'cool', '-100', 'Cool 100%'],
  ['de', '-35', '-35', 'Kühl 35%'],
  ['ja', 'neutral', '0', 'ニュートラル'],
  ['zh-Hans', '55', '55', '暖色 55%'],
  ['zh-Hant', '-80', '-80', '冷色 80%']
]) {
  test(`restores the ${locale} temperature description before hydration`, async ({ page }) => {
    await page.route('**/_app/**/*.js', (route) => route.abort());
    await page.addInitScript((preference) => localStorage.setItem('palette', preference), stored);
    await page.goto(`/${locale}/settings`);
    const slider = page.locator('#temperature');
    await expect(slider).toHaveValue(value);
    await expect(slider).toHaveAttribute('aria-valuetext', description);
  });
}

test('the icon-only mobile theme control follows shared header visibility', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/en', { waitUntil: 'networkidle' });
  const theme = page.getByRole('button', { name: /^Theme is / });
  await expect(theme).toHaveAccessibleName('Theme is System. Switch to Light.');
  await expect(theme).toHaveText('', { useInnerText: true });
  await theme.click();
  await expect(theme).toHaveAccessibleName('Theme is Light. Switch to Dark.');

  await page.goto('/en/settings', { waitUntil: 'networkidle' });
  await expect(theme).toHaveCount(0);
  await page.getByRole('link', { name: 'Appearance & language' }).click();
  await expect(page.getByRole('radio', { name: 'Light', exact: true })).toBeChecked();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(theme).toBeVisible();
  await page.goto('/en/morse/learn/session?step=1', { waitUntil: 'networkidle' });
  await expect(theme).toHaveCount(0);
});

test('the theme icon animates on change and respects reduced motion', async ({ page }) => {
  const theme = page.getByRole('button', { name: /^Theme is / });
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/en', { waitUntil: 'networkidle' });
    const durations = await theme.evaluate(async (button: HTMLButtonElement) => {
      button.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return button
        .getAnimations({ subtree: true })
        .map((animation) => Number(animation.effect?.getTiming().duration));
    });
    if (reducedMotion === 'reduce') expect(Math.max(0, ...durations)).toBeLessThan(1);
    else expect(durations.map(Math.round)).toContain(180);
  }
});
