import { expect, test, type Page } from '@playwright/test';
import { loadEnv } from 'vite';

test.use({ serviceWorkers: 'block' });

const googleEnabled = Boolean(
  loadEnv('production', process.cwd(), 'PUBLIC_GOOGLE_CLIENT_ID').PUBLIC_GOOGLE_CLIENT_ID
);

async function expectSignupChoices(page: Page) {
  const boxes = page.getByRole('checkbox');
  await expect(boxes).toHaveCount(2);
  await expect(boxes.first()).toHaveAccessibleName('Keep me informed about Morsewell');
  await expect(boxes.first()).toHaveAccessibleDescription(
    'Service updates, maintenance notices, bug fixes and support follow-ups.'
  );
  await expect(boxes.first()).toBeChecked();
  await expect(boxes.last()).toHaveAccessibleName('Keep me motivated and on track');
  await expect(boxes.last()).toHaveAccessibleDescription(
    'Personalised progress updates, practice reminders, learning tips, new features and occasional promotions.'
  );
  await expect(boxes.last()).not.toBeChecked();
  const tab = page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
  await boxes.first().focus();
  await page.keyboard.press(tab);
  await expect(boxes.last()).toBeFocused();
  await page.keyboard.press(tab);
  await expect(page.locator('form button[type=submit]')).toBeFocused();
}

const googleFixture = `
  let callback;
  window.google = { accounts: { id: {
    initialize(options) { callback = options.callback; },
    renderButton(host, options) {
      const button = document.createElement('button');
      button.textContent = 'Continue with Google';
      button.style.width = options.width + 'px';
      button.onclick = () => {
        options.click_listener();
        callback({ credential: 'local-test-credential' });
      };
      host.replaceChildren(button);
    }
  } } };
`;

for (const path of ['login', 'register']) {
  test(`${path} offers the configured sign-in methods and preserves password form entries`, async ({
    page
  }) => {
    let loads = 0;
    await page.route('https://accounts.google.com/**', (route) => {
      if (new URL(route.request().url()).pathname !== '/gsi/client') return route.abort();
      if (++loads === 1) return route.abort();
      return route.fulfill({ contentType: 'application/javascript', body: googleFixture });
    });
    await page.route('**/v1/auth/google', (route) =>
      route.fulfill({ status: 409, json: { code: 'GOOGLE_SIGNUP_REQUIRED' } })
    );
    await page.goto(`/en/${path}`);

    const name = page.getByLabel(path === 'login' ? 'Username or Email' : 'Username', {
      exact: true
    });
    const password = page.getByLabel('Password', { exact: true });
    const divider = page.getByText('or', { exact: true });
    const boxes = page.getByRole('checkbox');
    // The runtime Google setting replaces the prerendered form on mount.
    if (googleEnabled)
      await expect(page.getByRole('alert')).toContainText('Google sign-in is unavailable');
    await name.fill('kept-name');
    await password.fill('local-draft');
    await expect(divider).toHaveCount(0);
    if (path === 'register') await expectSignupChoices(page);
    else await expect(boxes).toHaveCount(0);
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Privacy policy' })
    ).toHaveAttribute('href', '/en/privacy');

    if (!googleEnabled) {
      await expect(page.getByRole('group', { name: 'Google sign-in' })).toHaveCount(0);
      await expect(password).toHaveValue('local-draft');
      expect(loads).toBe(0);
      return;
    }

    await expect(page.locator('.google-button')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    const google = page.getByRole('button', { name: 'Continue with Google' });
    await expect(google).toBeFocused();
    const formField = await name.boundingBox();
    expect(await google.boundingBox()).toMatchObject({ x: formField?.x, width: formField?.width });
    await expect(divider).toBeVisible();
    expect(loads).toBe(2);
    await expect(name).toHaveValue('kept-name');
    await expect(password).toHaveValue('local-draft');
    await google.click();

    const googleName = page.getByLabel('Choose your Morsewell username');
    await expect(googleName).toBeFocused();
    await expectSignupChoices(page);
    await boxes.last().press('Space');
    await expect(boxes.last()).toBeChecked();
    await expect(
      page.getByRole('main').getByRole('link', { name: 'Privacy policy' })
    ).toHaveAttribute('href', '/en/privacy');
    await expect(name).toHaveCount(0);
    await expect(password).toHaveCount(0);
    await expect(divider).toHaveCount(0);
    await googleName.fill('two words');
    expect(
      await googleName.evaluate((input: HTMLInputElement) => input.validity.patternMismatch)
    ).toBe(true);

    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(google).toBeFocused();
    await expect(divider).toBeVisible();
    await expect(boxes).toHaveCount(path === 'register' ? 2 : 0);
    await expect(name).toHaveValue('kept-name');
    await expect(password).toHaveValue('local-draft');
  });
}

test('runtime Google setting overrides prerender defaults without hydration errors', async ({
  page
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (/hydration/i.test(message.text())) errors.push(message.text());
  });
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: googleFixture })
  );
  await page.route('**/runtime-config.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `globalThis.__morsewell = ${JSON.stringify({
        PUBLIC_GOOGLE_CLIENT_ID: googleEnabled ? '' : '123-fixture.apps.googleusercontent.com',
        PUBLIC_API_BASE: '/v1',
        PUBLIC_TEST_ENVIRONMENT: 'false',
        PUBLIC_OFFICIAL_URL: 'https://morsewell.com'
      })}`
    })
  );
  await page.goto('/en/login');
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(
    googleEnabled ? 0 : 1
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://morsewell.com/en/login'
  );
  expect(errors).toEqual([]);
});

test('password recovery retries an invalid code and returns to login', async ({ page }) => {
  const email = 'learner@example.org';
  await page.route('**/v1/auth/request-password-reset', (route) => {
    expect(route.request().postDataJSON()).toEqual({ email });
    return route.fulfill({ json: { message: 'Check email' } });
  });
  await page.route('**/v1/auth/reset-password', (route) => {
    const body = route.request().postDataJSON();
    if (body.code === '111111')
      return route.fulfill({ status: 400, json: { code: 'VERIFICATION_CODE_INVALID' } });
    expect(body).toEqual({ email, code: '012345', new_password: 'replacement' });
    return route.fulfill({ json: { message: 'Password reset' } });
  });
  await page.goto('/en/login');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send verification code' }).click();
  const code = page.getByLabel('Verification code', { exact: true });
  await code.fill('111111');
  await page.getByLabel('New Password', { exact: true }).fill('replacement');
  const submit = page.getByRole('button', { name: 'Reset password', exact: true });
  await submit.click();
  await expect(page.getByText('Invalid verification code.')).toBeVisible();
  await code.fill('012345');
  await submit.click();
  await expect(page.getByText('Password reset. Sign in with your new password.')).toBeVisible();
  await expect(page.getByLabel('Username or Email')).toHaveValue(email);
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
});

test('recovery remains accessible when the browser blocks storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage denied', 'SecurityError');
      }
    });
  });
  await page.goto('/en/login');
  await page.getByRole('button', { name: 'Forgot password?' }).click({ timeout: 7000 });
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible();
});

test('mobile password signup submits all four choices independently', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: googleFixture })
  );
  await page.route('**/v1/auth/register', (route) =>
    route.fulfill({ status: 409, json: { code: 'CONFLICT' } })
  );
  await page.goto('/en/register');
  if (googleEnabled)
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expectSignupChoices(page);
  await page.getByLabel('Username', { exact: true }).fill('learner');
  await page.getByLabel('Email', { exact: true }).fill('learner@example.invalid');
  for (const name of ['Password', 'Confirm Password'])
    await page.getByLabel(name, { exact: true }).fill('test-password');
  const boxes = page.getByRole('checkbox');
  for (const service of [true, false])
    for (const learning of [false, true]) {
      await boxes.first().setChecked(service);
      await boxes.last().setChecked(learning);
      const sent = page.waitForRequest('**/v1/auth/register');
      await page.getByRole('button', { name: 'Register', exact: true }).click();
      expect((await sent).postDataJSON().email_preferences).toEqual({ service, learning });
      await expect(boxes.first()).toBeEnabled();
    }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

async function configureGoogle(page: Page) {
  await page.route('**/runtime-config.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `globalThis.__morsewell = {PUBLIC_GOOGLE_CLIENT_ID:'123-fixture.apps.googleusercontent.com',PUBLIC_API_BASE:'/v1'}`
    })
  );
  await page.route('https://accounts.google.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: googleFixture })
  );
}

test('focused registration submit clears the mobile navigation with Google enabled', async ({
  page
}) => {
  await configureGoogle(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en/register');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expectSignupChoices(page);
  const submit = page.locator('form button[type=submit]');
  await expect
    .poll(() =>
      submit.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const nav = document.querySelector('.bottom-nav')!.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return rect.top >= 0 && rect.bottom <= nav.top && button.contains(hit);
      })
    )
    .toBe(true);
});

test('direct Google sign-in collects choices only at new account confirmation', async ({
  page
}) => {
  await configureGoogle(page);
  await page.route('**/v1/auth/google', (route) => {
    expect(route.request().postDataJSON()).not.toHaveProperty('email_preferences');
    return route.fulfill({ status: 409, json: { code: 'GOOGLE_SIGNUP_REQUIRED' } });
  });
  await page.route('**/v1/auth/google/register', (route) =>
    route.fulfill({ status: 409, json: { code: 'USERNAME_ALREADY_IN_USE' } })
  );
  await page.goto('/en/login');
  const google = page.getByRole('button', { name: 'Continue with Google' });
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await google.click();
  await expect(page.getByRole('heading', { name: 'Register', exact: true })).toBeVisible();
  await expectSignupChoices(page);
  await page.getByRole('checkbox').last().check();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Login', exact: true })).toBeVisible();
  await google.click();
  await expect(page.getByRole('heading', { name: 'Register', exact: true })).toBeVisible();
  await expectSignupChoices(page);
  await page.getByLabel('Choose your Morsewell username').fill('learner');
  await page.getByRole('checkbox').first().uncheck();
  await page.getByRole('checkbox').last().check();
  const sent = page.waitForRequest('**/v1/auth/google/register');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    username: 'learner',
    email_preferences: { service: false, learning: true }
  });
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('checkbox').last()).toBeChecked();
});
