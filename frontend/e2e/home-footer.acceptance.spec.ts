import { expect, test, type Locator } from '@playwright/test';
import { installDeterministicAudioClock } from './audio-clock';
import { readOwnedAttempts, readOwnedSessions, resetAcceptance, resetToHome } from './helpers';

test('fresh guest launches Lesson 1 directly from Welcome and partial progress redirects Home and wordmark to Learn', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installDeterministicAudioClock(page);
  await resetToHome(page);
  await expect(page).toHaveURL(/\/en$/);
  await expect(page.locator('.welcome')).toBeVisible();
  await expect(page.locator('.navbar-brand')).toHaveAttribute('href', '/en');

  // Clicking "Start your first lesson" launches Lesson 1 directly (not /morse/learn).
  await page.getByRole('link', { name: 'Start your first lesson', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn\/session\?step=1$/);
  await expect(page.getByRole('heading', { name: 'Meet K' })).toBeVisible();

  // Complete the two short introductions and answer one prompt without finishing the lesson.
  for (const character of ['K', 'M']) {
    await page.getByRole('button', { name: `Listen to ${character}` }).click();
    const proceed = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(proceed).toBeVisible({ timeout: 10_000 });
    await proceed.click();
  }
  await page.getByRole('button', { name: 'Play sound', exact: true }).click();
  const selectK = page.getByRole('button', { name: 'Select K', exact: true });
  await expect(selectK).toBeEnabled({ timeout: 10_000 });
  await selectK.click();
  await expect.poll(async () => (await readOwnedAttempts(page)).length).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(() => localStorage.getItem('morsewell.home-history-hint'))).toBe('1');

  // Exit mid-lesson (zero completed guided sessions) -> lands cleanly on /morse/learn.
  await page.getByRole('button', { name: 'End session', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'End session', exact: true })
    .click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.navbar-brand')).toHaveAttribute('href', '/en/morse/learn');

  const sessions = await readOwnedSessions(page);
  expect(sessions.some((session) => session.status === 'completed')).toBe(false);

  // Navigating directly to /en or clicking the Morsewell wordmark routes straight to /morse/learn.
  await page.goto('/en');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.welcome')).toHaveCount(0);

  await page.goto('/en/about');
  await expect(page.locator('.navbar-brand')).toHaveAttribute('href', '/en/morse/learn');
  await page.locator('.navbar-brand').click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
});

test('entering Lesson 1 from Welcome and leaving immediately at 0/12 redirects wordmark and Home to Learn', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await resetToHome(page);
  await expect(page).toHaveURL(/\/en$/);
  await expect(page.locator('.welcome')).toBeVisible();
  await expect(page.locator('.navbar-brand')).toHaveAttribute('href', '/en');

  // Click "Start your first lesson" and leave immediately without submitting any answer.
  await page.getByRole('link', { name: 'Start your first lesson', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn\/session\?step=1$/);
  await expect(page.getByRole('heading', { name: 'Meet K' })).toBeVisible();

  await page.getByRole('button', { name: 'End session', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'End session', exact: true })
    .click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);

  expect(await readOwnedAttempts(page)).toHaveLength(0);
  const sessions = await readOwnedSessions(page);
  expect(sessions.some((session) => session.status === 'completed')).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('morsewell.training-started'))).toBe('1');
  expect(await page.evaluate(() => localStorage.getItem('morsewell.home-history-hint'))).toBe('1');

  // Top-left Morsewell wordmark immediately targets /en/morse/learn and never returns to Welcome.
  await expect(page.locator('.navbar-brand')).toHaveAttribute('href', '/en/morse/learn');
  await page.locator('.navbar-brand').click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.welcome')).toHaveCount(0);

  // Directly navigating to /en redirects straight to /en/morse/learn (never Welcome).
  await page.goto('/en');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.welcome')).toHaveCount(0);
});

test('returning learner hitting Home after saving before first answer redirects to Learn with resume action', async ({
  page
}) => {
  await resetToHome(page);
  await page.getByRole('link', { name: 'Start your first lesson' }).click();
  await expect(page.getByRole('heading', { name: 'Meet K' })).toBeVisible();
  await page.getByRole('button', { name: 'Save & leave' }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.getByRole('link', { name: 'Resume lesson' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start lesson 1', exact: true })).toHaveCount(0);
  await page.goto('/en');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await page.getByRole('link', { name: /Resume lesson/ }).click();
  await expect(page).toHaveURL(/resume=/);
  await expect(page.getByRole('heading', { name: 'Session paused' })).toBeVisible();
  await page.locator('.paused-banner').getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'Meet K' })).toBeVisible();
});

test('Profile, Learn, Progress and Morse table keep their destination icons and clean access across navigation', async ({
  page
}) => {
  async function expectDestination(link: Locator, path: string, icon: string) {
    await expect(link).toHaveAttribute('href', `/en${path}`);
    await expect(link.locator(`svg.lucide-${icon}[aria-hidden="true"]`)).toBeVisible();
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await resetToHome(page, 'Returning learner / populated history');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.navbar-brand')).toHaveAttribute('href', '/en/morse/learn');

  // Desktop: Morse table is reachable from footer and from Progress -> Characters.
  await expect(
    page.getByRole('contentinfo').getByRole('link', { name: 'Morse table', exact: true })
  ).toHaveAttribute('href', '/en/morse');
  await page.goto('/en/morse/progress?view=characters');
  const table = page.getByRole('main').getByRole('link', { name: 'Morse table', exact: true });
  await expectDestination(table, '/morse', 'book-open');

  const profileItem = page.getByRole('menuitem', { name: 'Profile', exact: true });
  await page.getByRole('button', { name: 'Guest', exact: true }).press('ArrowDown');
  await expectDestination(profileItem, '/profile', 'user');
  await expect(profileItem).toBeFocused();
  await profileItem.press('Enter');
  await expect(page).toHaveURL(/\/en\/profile$/);

  await page.setViewportSize({ width: 390, height: 844 });
  const tabs = page.locator('.bottom-nav');
  const learn = tabs.getByRole('link', { name: 'Learn', exact: true });
  const more = tabs.getByRole('link', { name: 'More', exact: true });
  await expectDestination(learn, '/morse/learn', 'radio');
  await expect(more).toHaveAttribute('aria-current', 'location');
  await more.click();
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Learn', exact: true })
  ).toHaveCount(0);
  await expectDestination(table, '/morse', 'book-open');
  await expectDestination(
    page.getByRole('main').getByRole('link', { name: 'Profile', exact: true }),
    '/profile',
    'user'
  );
  await table.click();
  await expect(page).toHaveURL(/\/en\/morse$/);
  await expect(page.getByRole('heading', { name: 'Morse table', level: 1 })).toBeVisible();

  const progress = tabs.getByRole('link', { name: 'Progress', exact: true });
  await expectDestination(progress, '/morse/progress', 'layout-dashboard');
  await progress.click();
  await expect(progress).toHaveAttribute('aria-current', 'page');

  await learn.click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(learn).toHaveAttribute('aria-current', 'page');

  await page.setViewportSize({ width: 1440, height: 900 });
  await resetAcceptance(page, 'Synthetic account / pending sync', /\/en\/settings$/);
  await page.getByRole('button', { name: 'Synthetic learner', exact: true }).press('ArrowDown');
  await expectDestination(profileItem, '/profile', 'user');
});

test('returning learners auto-redirect from Home to Learn without loops and newcomers stay on Welcome', async ({
  page
}) => {
  await page.setViewportSize({ width: 959, height: 844 });
  await resetToHome(page);
  await expect(page).toHaveURL(/\/en$/);
  await expect(page.locator('.welcome')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
  await expect(page.locator('.site-footer--minimal')).toBeHidden();
  await expect(page.locator('.navbar-mobile button')).toBeVisible();
  await expect(page.locator('.bottom-nav')).toBeHidden();

  await resetToHome(page, 'Returning learner / populated history');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.getByRole('contentinfo')).toBeHidden();
  await expect(page.locator('.navbar')).toBeHidden();
  const tabs = page.locator('.bottom-nav');
  await expect(tabs.getByRole('link', { name: 'Learn' })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('link', { name: 'Practice' }).click();
  await expect(page).toHaveURL(/\/en\/morse\/practice$/);
  await expect(tabs.getByRole('link', { name: 'Practice' })).toHaveAttribute(
    'aria-current',
    'page'
  );
  await page.goBack();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(tabs).toBeVisible();

  await page.setViewportSize({ width: 960, height: 844 });
  await expect(page.locator('.navbar-desktop')).toBeVisible();
  await expect(tabs).toBeHidden();
  await expect(page.getByRole('contentinfo').getByRole('link')).toHaveText([
    'Morse table',
    'About',
    'GitHub'
  ]);

  // Visiting About and clicking Back never triggers a redirect loop.
  await page.getByRole('contentinfo').getByRole('link', { name: 'About', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/about$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);

  // Returning learners hitting a localized root preserve the locale on redirect.
  await page.goto('/de');
  await expect(page).toHaveURL(/\/de\/morse\/learn$/);
  await expect(page.getByRole('contentinfo')).toBeVisible();
});

test('signing out from More updates the navigation on an open tab', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await resetAcceptance(page, 'Synthetic account / pending sync', /\/en\/settings$/);
  const learnTab = await context.newPage();
  await learnTab.setViewportSize({ width: 390, height: 844 });
  await learnTab.goto('/en');
  await expect(learnTab).toHaveURL(/\/en\/morse\/learn$/);
  await expect(learnTab.locator('.bottom-nav')).toBeVisible();
  const footer = learnTab.getByRole('contentinfo');
  await expect(footer).toBeHidden();
  await learnTab.setViewportSize({ width: 1280, height: 900 });
  await expect(footer.getByRole('link')).toHaveText(['Morse table', 'About', 'GitHub']);
  await footer.getByRole('button', { name: /Morsewell v/ }).click();
  await expect(learnTab.getByRole('dialog', { name: 'What’s new' })).toBeVisible();
  await learnTab.keyboard.press('Escape');
  await learnTab.setViewportSize({ width: 390, height: 844 });
  await page.locator('.bottom-nav').getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(page).toHaveURL(/\/en$/);
  await expect(
    page.locator('.navbar-account').getByRole('button', { name: 'Guest' })
  ).toBeVisible();
  await expect(page.locator('.navbar-mobile button')).toBeVisible();
  await expect(page.locator('.bottom-nav')).toBeHidden();
  await learnTab.setViewportSize({ width: 1280, height: 900 });
  await expect(
    learnTab.locator('.navbar-account').getByRole('button', { name: 'Guest' })
  ).toBeVisible();
});

test('an unknown session-like URL uses the normal error navigation', async ({
  page,
  browserName
}) => {
  await page.setViewportSize({ width: 959, height: 844 });
  await page.goto('/en/morse/learn/session-missing');
  await expect(page.locator('main .error-actions')).toBeVisible();
  await expect(page.locator('.navbar')).toBeHidden();
  await expect(page.locator('.bottom-nav')).toBeVisible();
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await page.setViewportSize({ width: 960, height: 844 });
  await expect(page.locator('.navbar-desktop')).toBeVisible();
  await expect(page.locator('.bottom-nav')).toBeHidden();
});

test('Welcome lesson rows and returning Learn view fit at 200% text on a narrow phone', async ({
  page
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  for (const [scenario, selector] of [
    ['New learner / empty history', '.lesson-preview li'],
    ['Returning learner / populated history', '.course-progress-count']
  ] as const) {
    await resetToHome(page, scenario);
    await page.goto('/de');
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const items = page.locator(selector);
    await expect(items.first()).toBeVisible();
    for (const item of await items.all()) {
      const box = (await item.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
  }
});
