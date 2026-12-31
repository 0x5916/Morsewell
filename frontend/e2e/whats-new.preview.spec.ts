import { expect, test, type Page } from '@playwright/test';
import { release } from '../scripts/release';
import { GITHUB_URL } from '../src/lib/seo';

test.use({ storageState: { cookies: [], origins: [] } });

async function configureInvite(page: Page, invite: string) {
  await page.route('**/runtime-config.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `globalThis.__morsewell = ${JSON.stringify({ PUBLIC_API_BASE: '/v1', PUBLIC_DISCORD_INVITE_URL: invite })}`
    })
  );
}

for (const invite of ['', 'https://discord.gg/fixture']) {
  test(`footers and mobile More use the ${invite ? 'configured' : 'empty'} invite`, async ({
    page
  }) => {
    await configureInvite(page, invite);
    const discord = invite ? ['Join us on Discord'] : [];
    const footer = page.getByRole('contentinfo');
    await page.goto('/en', { waitUntil: 'networkidle' });
    const projectLinks = footer.getByRole('navigation', { name: 'Morsewell' });
    await expect(projectLinks.getByRole('link')).toHaveText([
      'About',
      'Resources & settings',
      'Privacy policy',
      'GitHub',
      ...discord
    ]);
    if (invite) await expect(projectLinks.getByRole('link').last()).toHaveAttribute('href', invite);

    await page.goto('/en/more', { waitUntil: 'networkidle' });
    await expect(footer.getByRole('link')).toHaveText([
      'Morse table',
      'About',
      'GitHub',
      ...discord
    ]);
    if (invite) await expect(footer.getByRole('link').last()).toHaveAttribute('href', invite);

    await page.setViewportSize({ width: 375, height: 844 });
    await expect(footer).toBeHidden();
    const community = page.locator('section').filter({ hasText: 'Community' });
    await expect(community.getByRole('link')).toHaveText(['Forum', ...discord]);
    if (invite) await expect(community.getByRole('link').last()).toHaveAttribute('href', invite);
    const project = page.locator('section').filter({ hasText: 'The project' });
    await expect(project.getByRole('link')).toHaveText(['About', 'Privacy policy', 'GitHub']);
    await expect(project.getByRole('link', { name: 'About' })).toHaveAttribute('href', '/en/about');
    await expect(project.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      '/en/privacy'
    );
    await expect(project.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', GITHUB_URL);
    await expect(project.locator('.release-version')).toHaveText(release);
    await project.getByRole('button', { name: /What’s new/ }).click();
    const dialog = page.getByRole('dialog', { name: 'What’s new' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('morsewell.whats-new'))).toBe(release);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByRole('dialog', { name: 'What’s new' })).toHaveCount(0);
  });

  test(`release tour and forum share the ${invite ? 'configured' : 'empty'} invite`, async ({
    page
  }) => {
    await configureInvite(page, invite);
    await page.goto('/en');
    const modal = page.getByRole('dialog', { name: 'What’s new' });
    await expect(modal).toHaveCount(0);
    await page
      .getByRole('contentinfo')
      .getByRole('button', { name: /What’s new/ })
      .click();
    await expect(modal.getByRole('heading')).toHaveText('A calmer interface');
    await page.keyboard.press('Shift+Tab');
    await expect(modal.getByRole('button', { name: 'Next' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(modal.locator('header button')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(modal.getByRole('heading')).toHaveText('Streamlined Learn and Practice');
    await modal.getByRole('button', { name: 'Previous' }).click();
    await expect(modal.getByRole('heading')).toHaveText('A calmer interface');
    const link = modal.getByRole('link', { name: 'Join us on Discord' });
    for (let i = 1; i < (invite ? 5 : 4); i++)
      await modal.getByRole('button', { name: 'Next' }).click();
    if (invite) await expect(link).toHaveAttribute('href', invite);
    else
      await expect(modal.getByRole('heading')).toHaveText(
        'Full-year calendar and clearer Settings'
      );
    await modal.getByRole('button', { name: 'Done' }).click();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(modal).toHaveCount(0);
    await page.goto('/en/settings');
    const releaseInfo = page.locator('.settings-release');
    await expect(releaseInfo.locator('.release-version')).toHaveText(release);
    const open = releaseInfo.getByRole('button', { name: /What’s new/ });
    await expect(open).toContainText('What’s new');
    await open.click();
    await expect(modal.getByRole('heading')).toHaveText('A calmer interface');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    const version = page
      .getByRole('contentinfo')
      .getByRole('button', { name: `Morsewell ${release} · What’s new` });
    await expect(version).toContainText('What’s new');
    await version.click();
    await expect(modal).toContainText(release);
    await page.keyboard.press('Escape');
    await expect(version).toBeFocused();
    await page.goto('/en/forum', { waitUntil: 'networkidle' });
    const forumInvite = page.getByRole('main').getByRole('link', { name: 'Join us on Discord' });
    if (invite) await expect(forumInvite).toHaveAttribute('href', invite);
    else await expect(forumInvite).toHaveCount(0);
  });
}

test('Previous at step 1 keeps focus inside the dialog and preserves arrow shortcuts', async ({
  page
}) => {
  await page.goto('/en/morse/practice', { waitUntil: 'networkidle' });
  await page
    .getByRole('contentinfo')
    .getByRole('button', { name: /What’s new/ })
    .click();
  const modal = page.getByRole('dialog', { name: 'What’s new' });
  await expect(modal.getByRole('heading')).toHaveText('A calmer interface');

  await page.keyboard.press('ArrowRight');
  await expect(modal.getByRole('heading')).toHaveText('Streamlined Learn and Practice');

  const previous = modal.getByRole('button', { name: 'Previous' });
  const next = modal.getByRole('button', { name: 'Next' });
  await previous.focus();
  await expect(previous).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(modal.getByRole('heading')).toHaveText('A calmer interface');
  await expect(previous).toBeDisabled();
  await expect(next).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(modal.getByRole('heading')).toHaveText('Streamlined Learn and Practice');

  await previous.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(modal.getByRole('heading')).toHaveText('A calmer interface');
  await expect(next).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(modal.getByRole('heading')).toHaveText('Streamlined Learn and Practice');
});

test('a new release opens at phone width with reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('morsewell.whats-new', 'v0.0.9'));
  await page.goto('/de/settings');
  await page.locator('.settings-release button').click();
  const modal = page.getByRole('dialog', { name: 'Was ist neu?' });
  await modal.getByRole('button', { name: 'Ganzjahres-Heatmap und Einstellungen' }).click();
  await expect(modal.getByRole('heading')).toHaveText('Ganzjahres-Heatmap und Einstellungen');
  expect(
    await modal.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        !el.querySelector('svg.stage')?.getAnimations({ subtree: true }).length
    )
  ).toBe(true);
  await modal.getByRole('button', { name: 'Schließen' }).click();
  await expect(modal).toHaveCount(0);
});

for (const locale of ['ja', 'zh-Hans', 'zh-Hant']) {
  test(`all tour pages fit a narrow screen in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await configureInvite(page, 'https://discord.gg/fixture');
    await page.goto('/' + locale + '/settings');
    const releaseButton = page.locator('.settings-release .release-link');
    const settingsBox = (await releaseButton.boundingBox())!;
    expect(settingsBox.width).toBeGreaterThanOrEqual(43.99);
    expect(settingsBox.height).toBeGreaterThanOrEqual(43.99);
    expect(settingsBox.x + settingsBox.width).toBeLessThanOrEqual(320.5);
    await releaseButton.click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    expect(
      (await modal.locator('.steps button').first().boundingBox())!.width
    ).toBeGreaterThanOrEqual(44);
    for (let i = 0; i < 5; i++) {
      await expect(modal.getByRole('heading')).not.toHaveText('');
      expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await modal.locator('footer .btn-primary').click();
    }
    await expect(modal).toHaveCount(0);

    for (const path of [`/${locale}/more`, `/${locale}`]) {
      await page.goto(path);
      const trigger = page.locator('.release-link').first();
      const box = (await trigger.boundingBox())!;
      expect(box.width, `${locale} ${path} width`).toBeGreaterThanOrEqual(43.99);
      expect(box.height, `${locale} ${path} height`).toBeGreaterThanOrEqual(43.99);
      expect(box.x + box.width, `${locale} ${path} right`).toBeLessThanOrEqual(320.5);
    }
  });
}

test('keeps pagination centred beside a long translated action', async ({ page }) => {
  await page.setViewportSize({ width: 481, height: 700 });
  await configureInvite(page, 'https://discord.gg/fixture');
  await page.goto('/de/settings');
  await page.locator('.settings-release button').click();
  const modal = page.getByRole('dialog', { name: 'Was ist neu?' });
  await expect(modal).toBeVisible();
  const centreOffset = await modal.evaluate((el) => {
    const steps = [...el.querySelectorAll<HTMLElement>('.steps button')];
    const first = steps[0].getBoundingClientRect();
    const last = steps[steps.length - 1].getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return (
      (first.left + first.width / 2 + last.left + last.width / 2) / 2 - (box.left + box.width / 2)
    );
  });
  expect(Math.abs(centreOffset)).toBeLessThanOrEqual(1);
});

test('the localized home page leaves release notes closed', async ({ page }) => {
  await page.goto('/');
  await page.waitForURL('**/en');
  await expect(page.locator('.welcome')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'What’s new' })).toHaveCount(0);
});

test('a previous release auto-opens once and dismissal persists locally', async ({ page }) => {
  await page.addInitScript((stored) => {
    if (!localStorage.getItem('morsewell.whats-new'))
      localStorage.setItem('morsewell.whats-new', stored);
  }, 'v0.1.3');
  await page.goto('/en');
  const modal = page.getByRole('dialog', { name: 'What’s new' });
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('morsewell.whats-new'))).toBe(release);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(modal).toHaveCount(0);
  await page
    .getByRole('contentinfo')
    .getByRole('button', { name: /What’s new/ })
    .click();
  await expect(modal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await page.addInitScript(() => localStorage.setItem('morsewell.whats-new', 'v0.0.8'));
  await page.reload({ waitUntil: 'networkidle' });
  await expect(modal).toBeVisible();
});

test('legacy lesson progress identifies an existing learner and redirects to Learn', async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem('learn.lesson', '4'));
  await page.goto('/en');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.getByRole('dialog', { name: 'What’s new' })).toBeVisible();
});

test('training suppresses automatic announcements until the next Home visit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('morsewell.whats-new', 'v0.0.9'));
  await page.goto('/en/morse/practice', { waitUntil: 'networkidle' });
  const modal = page.getByRole('dialog', { name: 'What’s new' });
  await expect(modal).toHaveCount(0);
  await page.locator('.navbar-brand').click();
  await expect(page).toHaveURL(/\/en$/);
  await expect(modal).toHaveCount(0);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(modal).toBeVisible();
});

test('a lesson session suppresses automatic announcements on the following Learn visit', async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem('morsewell.whats-new', 'v0.0.9'));
  await page.goto('/en/morse/learn/session?step=1', { waitUntil: 'networkidle' });
  const modal = page.getByRole('dialog', { name: 'What’s new' });
  await expect(modal).toHaveCount(0);
  await page.getByRole('button', { name: 'End session', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'End session', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(modal).toHaveCount(0);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(modal).toBeVisible();
});
