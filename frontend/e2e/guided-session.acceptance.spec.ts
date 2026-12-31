import { expect, test, type Page } from '@playwright/test';
import {
  readGuidedCheckpoint,
  readOwnedAttempts,
  readOwnedSessions,
  resetAcceptance,
  resetToHome
} from './helpers';
import { installDeterministicAudioClock } from './audio-clock';
import { expectPhoneQwerty } from './phone-keyboard';

type GuidedPrompt = {
  id: string;
  spec: { kind: string; expectedText: string };
};

type GuidedCheckpoint = {
  state: {
    phase: string;
    currentPromptIndex: number;
    prompts: GuidedPrompt[];
  };
};

/** Hold the simulated tone long enough to inspect what the user sees during playback. */
async function holdAudio(page: Page) {
  await page.evaluate(() => document.documentElement.setAttribute('data-hold-test-audio', ''));
}

async function finishAudio(page: Page) {
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-hold-test-audio');
    window.dispatchEvent(new Event('finish-test-audio'));
  });
}

async function checkRecall(page: Page, expected: string, touch: boolean) {
  const prompt = page.locator('.recognition');
  const play = prompt.getByRole('button', { name: 'Play sound', exact: true });
  const replay = prompt.getByRole('button', { name: 'Replay sound', exact: true });
  const input = prompt.getByRole('textbox', { name: 'Type your answer' });
  const transition = prompt.getByText(
    'Type one character to submit. Your answer counts toward your guided lesson targets.'
  );
  const listening = prompt.getByText('Listening…', { exact: true });
  await expect(play).toBeEnabled();
  await expect(transition).toBeVisible();
  await expect(input).toHaveCount(0);
  if (!touch) await expect(play.locator('kbd')).toBeVisible();
  const decoded = new RegExp(`\\b${expected}\\b|[.·•−–-]{2,}`);
  for (const control of [play, replay]) {
    await holdAudio(page);
    if (touch) await control.tap();
    else await page.keyboard.press('Space');
    await expect(listening).toHaveCount(1);
    await expect(input).toHaveCount(0);
    await expect(transition).toBeHidden();
    await expect(prompt.locator('[aria-keyshortcuts~="Space"]')).toHaveCount(0);
    await expect(prompt).not.toContainText(decoded);
    await finishAudio(page);
    await expect(input).toBeEnabled();
    if (!touch)
      await expect(
        prompt.getByText('Type one character. Your answer is submitted automatically.')
      ).toBeVisible();
    await expect(prompt.getByRole('heading', { name: 'What did you hear?' })).toBeVisible();
    await expect(transition).toBeHidden();
    await expect(replay).toBeEnabled();
    await expect(listening).toHaveCount(0);
    const fieldBox = await input.boundingBox();
    const replayBox = await replay.boundingBox();
    const viewport = page.viewportSize()!;
    // The field keeps the optical centre; the compact replay sits right of it.
    expect(Math.abs(fieldBox!.x + fieldBox!.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
    expect(Math.round(replayBox!.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(replayBox!.height)).toBeGreaterThanOrEqual(44);
    expect(Math.round(replayBox!.width)).toBeLessThanOrEqual(48);
    expect(replayBox!.x).toBeGreaterThanOrEqual(fieldBox!.x + fieldBox!.width);
    expect(
      Math.abs(replayBox!.y + replayBox!.height / 2 - (fieldBox!.y + fieldBox!.height / 2))
    ).toBeLessThanOrEqual(2);
    await expect(
      prompt.getByText('Replay restarts timing. A correct answer still counts.')
    ).toHaveCount(0);
    if (!touch) {
      await replay.hover();
      await expect
        .poll(() => replay.evaluate((el) => getComputedStyle(el, '::after').opacity))
        .toBe('1');
      await replay.focus();
      await expect
        .poll(() => replay.evaluate((el) => getComputedStyle(el, '::after').opacity))
        .toBe('1');
      // Return focus to the field for the rest of the recall checks.
      await input.focus();
    }
    if (touch) {
      await expect(input).toHaveAttribute('inputmode', 'none');
      await expect(prompt.getByRole('checkbox', { name: 'Lesson keys only' })).toHaveCount(0);
      // Both lesson keys remain enabled across prompts, independent of the answer.
      await expect(prompt.locator('.keys .character:enabled')).toHaveText(['K', 'M']);
      await expect(prompt.locator('header')).not.toContainText(decoded);
    } else {
      await expect(prompt).not.toContainText(decoded);
      await expect(input).toBeFocused();
    }
  }
  const answerBox = await input.boundingBox();
  const fieldHeight = answerBox!.height;
  if (touch) {
    await expectPhoneQwerty(page);
  }
  if (touch) await prompt.getByRole('button', { name: expected, exact: true }).tap();
  else {
    // Exercise a stray keystroke. Firefox implements fill() with IME composition events.
    await input.press('a');
    await expect(input).toHaveValue('');
    await expect(prompt.getByText('Use only these lesson characters: K, M.')).toBeVisible();
    await input.fill(expected);
  }
  const proceed = prompt.getByRole('button', { name: 'Play next sound', exact: true });
  await expect(proceed).toBeEnabled();
  await expect(replay).toHaveCount(0);
  await expect(proceed).toHaveAttribute('aria-keyshortcuts', 'Enter');
  // Feedback content and its progression action stay one compact group.
  const feedbackGap = await prompt.evaluate((section) => {
    const action = section.querySelector('.feedback-action');
    const previous = action?.previousElementSibling;
    if (!action || !previous) return null;
    return action.getBoundingClientRect().top - previous.getBoundingClientRect().bottom;
  });
  expect(feedbackGap).not.toBeNull();
  expect(feedbackGap!).toBeGreaterThanOrEqual(8);
  expect(feedbackGap!).toBeLessThanOrEqual(40);
  await expect(proceed).toBeInViewport({ ratio: 1 });
  if (touch) await proceed.tap();
  else await page.keyboard.press('Enter');
  if (touch) {
    await expect(input).toBeEnabled();
    expect(await input.boundingBox()).toEqual(answerBox);
  }
  return fieldHeight;
}

async function completeGuidedLesson(page: Page, touch: boolean) {
  test.setTimeout(120_000);
  await resetToHome(page);
  await installDeterministicAudioClock(page);
  await page.goto('/morse/learn/session?step=1');

  await expect
    .poll(async () => (await readGuidedCheckpoint(page)) !== null, { timeout: 10_000 })
    .toBe(true);
  const checkpoint = (await readGuidedCheckpoint(page)) as GuidedCheckpoint;
  const prompts = checkpoint.state.prompts;
  const firstRecall = prompts.findIndex((prompt) => prompt.spec.kind === 'recall');
  expect(firstRecall).toBeGreaterThan(0);
  let singleFieldHeight: number | null = null;

  for (const [index, prompt] of prompts.entries()) {
    const { kind, expectedText: expected } = prompt.spec;
    if (kind === 'introduction') {
      const listen = page.getByRole('button', { name: `Listen to ${expected}` });
      if (index === 0) {
        await holdAudio(page);
        if (touch) await listen.tap();
        else await listen.press('Enter');
        await expect(
          page.getByText('Listening…', { exact: true }).filter({ visible: true })
        ).toHaveCount(1);
        await expect(page.locator('.introduction [aria-keyshortcuts]')).toHaveCount(0);
        await finishAudio(page);
      } else if (await listen.isVisible()) await listen.click();
      const proceed = page.getByRole('button', { name: 'Continue' });
      await expect(proceed).toBeVisible({ timeout: 10_000 });
      await proceed.click();
    } else if (index === firstRecall) {
      singleFieldHeight = await checkRecall(page, expected, touch);
    } else {
      if (kind === 'short-group' && prompts[index - 1]?.spec.kind !== kind) {
        await expect(
          page.getByText(
            `Listen for ${expected.length} characters. Type them in order. The group counts once toward this session only.`
          )
        ).toBeVisible();
      }
      const play = page.getByRole('button', { name: 'Play sound' });
      if (await play.isVisible().catch(() => false)) await play.click();

      // The desktop run reproduces the five-of-eleven rounding case.
      const correct = touch || index < firstRecall + 5;
      const other = expected[0] === 'K' ? 'M' : 'K';
      const response = correct ? expected : other + expected.slice(1);
      if (kind === 'recall' || kind === 'short-group') {
        const input = page.getByRole('textbox', { name: 'Type your answer' });
        await expect(input).toBeEnabled({ timeout: 10_000 });
        if (kind === 'short-group' && singleFieldHeight !== null) {
          // Multi-character fields share the single-character height; only width grows.
          const groupBox = (await input.boundingBox())!;
          expect(groupBox.height).toBeCloseTo(singleFieldHeight, 1);
          expect(groupBox.width).toBeGreaterThan(groupBox.height);
        }
        if (touch) {
          const key = (ch: string) => page.getByRole('button', { name: ch, exact: true });
          if (kind === 'short-group') {
            await key(other).tap();
            await key('Backspace').tap();
            await expect(input).toHaveValue('');
          }
          for (const ch of response) await key(ch).tap();
        } else await input.fill(response);
      } else {
        const option = page.getByRole('button', { name: `Select ${response}`, exact: true });
        await expect(option).toBeEnabled({ timeout: 10_000 });
        await option.click();
      }

      const next = prompts[index + 1]?.spec;
      const sameFormat = next?.kind === kind && next.expectedText.length === expected.length;
      const proceed = page.getByRole('button', {
        name: correct && sameFormat ? 'Play next sound' : 'Continue',
        exact: true
      });
      await expect(proceed).toBeVisible({ timeout: 10_000 });
      await proceed.click();
    }

    await expect
      .poll(
        async () => {
          const next = (await readGuidedCheckpoint(page)) as GuidedCheckpoint | null;
          return next?.state.currentPromptIndex ?? prompts.length;
        },
        { timeout: 10_000 }
      )
      .toBeGreaterThan(index);
  }

  await expect(page.getByRole('region', { name: 'Session results' })).toBeVisible({
    timeout: 10_000
  });
  await expect.poll(async () => readGuidedCheckpoint(page)).toBeNull();

  const sessions = await readOwnedSessions(page);
  const attempts = await readOwnedAttempts(page);
  const guided = sessions.filter((session) => session.mode === 'guided');
  expect(guided).toHaveLength(1);
  expect(guided[0]).toMatchObject({ status: 'completed', completedPromptCount: prompts.length });
  expect(attempts.length).toBeGreaterThan(0);
  expect(new Set(attempts.map((attempt) => attempt.id)).size).toBe(attempts.length);
  expect(attempts.every((attempt) => attempt.sessionId === guided[0].id)).toBe(true);
  expect(attempts.filter((attempt) => attempt.promptId === prompts[firstRecall].id)).toEqual([
    expect.objectContaining({
      replayCount: 1,
      isCorrect: true,
      inputMode: touch ? 'touch' : 'keyboard'
    })
  ]);

  if (!touch) {
    const result = page.getByRole('region', { name: 'Session results' });
    for (const summary of await result.locator(':scope > details > summary').all())
      await expect(summary).toHaveCSS('text-align', 'start');
    await expect(result.getByText('5 of 11 scored answers correct')).toBeVisible();
    await expect(result.getByText(/Lesson 1 is still in progress/)).toBeVisible();
    await expect(result.locator('.unlock-checks')).toHaveJSProperty('open', true);
    await expect(result.getByText('45%', { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Finish for today' })).toHaveCount(1);
  if (touch) await page.getByRole('button', { name: 'Finish for today' }).click();
  else {
    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: 'Session complete' })).toBeVisible();
    expect(await readGuidedCheckpoint(page)).toBeNull();
  }
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  expect(
    (await readOwnedSessions(page)).filter((session) => session.mode === 'guided')
  ).toHaveLength(1);
  if (!touch) {
    await page.goto('/en/morse/progress');
    const activity = page.getByRole('region', { name: 'Recent activity summary' });
    await expect(activity.getByText('Completed sessions', { exact: true })).toBeVisible();
    await expect(activity.getByText('Time in completed sessions')).toBeVisible();
    await expect(activity.locator('.accuracy-measure')).toHaveText('45%');
    await page.getByRole('link', { name: 'History', exact: true }).click();
    await expect(page.getByText('45%', { exact: true })).toBeVisible();
  }
}

test('a guided lesson completes once with phase-specific playback cues and keyboard replay', async ({
  page
}) => {
  await completeGuidedLesson(page, false);
});

test.describe('guided playback on a phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    screen: { width: 390, height: 844 },
    hasTouch: true,
    colorScheme: 'dark'
  });

  test('tapping Play, Replay and Continue completes the guided lesson once', async ({ page }) => {
    await completeGuidedLesson(page, true);
  });

  test('an engaged phone keyboard stays focused between mixed prompts and ignores early typing', async ({
    page
  }) => {
    await resetToHome(page, 'Returning learner / populated history');
    await installDeterministicAudioClock(page);
    await page.goto('/en/morse/learn/session?check=KM');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Start first-listen check').tap();
    await button('Use system keyboard').tap();
    await expect(button('Use app keyboard')).toBeVisible();
    const answer = page.getByRole('textbox', { name: 'Type your answer' });
    await expect(answer).toBeFocused();
    const nativeField = (await answer.elementHandle())!;
    await holdAudio(page);
    await page.keyboard.type('K');
    await expect(page.getByRole('progressbar', { name: 'Prompt 2 of 20' })).toBeVisible();
    await expect(page.locator('.recognition .playback-state')).toBeVisible();
    expect(await nativeField.evaluate((field) => field === document.activeElement)).toBe(true);
    await page.keyboard.type('X');
    await finishAudio(page);
    await expect(page.getByRole('heading', { name: 'What did you hear?' })).toBeVisible();
    await expect(answer).toBeFocused();
    expect(await answer.evaluate((field, previous) => field === previous, nativeField)).toBe(true);
    await expect(answer).toHaveValue('');
    await expect
      .poll(() => readGuidedCheckpoint(page))
      .toMatchObject({
        state: { phase: 'answering', attempts: [{ enteredText: 'K', inputMode: 'keyboard' }] }
      });
  });

  test('punctuation stays available on letter prompts after it enters the curriculum', async ({
    page
  }) => {
    await resetAcceptance(page, 'Course complete', /\/en\/morse\/learn$/);
    await installDeterministicAudioClock(page);
    // Lesson 12 introduces the period. Lesson 13 introduces N.
    await page.goto('/en/morse/learn/session?step=13');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Listen to N').tap();
    await button('Continue').tap();
    const checkpoint = (await readGuidedCheckpoint(page)) as GuidedCheckpoint;
    const prompts = checkpoint.state.prompts;
    for (const [index, { spec }] of prompts.entries()) {
      if (spec.kind === 'introduction') continue;
      await expect(
        page.getByRole('progressbar', { name: `Prompt ${index + 1} of ${prompts.length}` })
      ).toBeVisible();
      const play = button('Play sound');
      if (await play.isVisible()) await play.tap();
      if (spec.kind === 'recall') {
        const answer = page.getByRole('textbox', { name: 'Type your answer' });
        await expect(answer).toBeEnabled();
        await expect(button('Comma')).toBeDisabled();
        await expect(button('N')).toBeEnabled();
        // Punctuation is directly accessible on the single-layer deck.
        await button('Period').tap();
        if (spec.expectedText !== '.') {
          await expect(button('Your answer · .')).toBeEnabled();
          return;
        }
      } else {
        await button(`Select ${spec.expectedText}`).tap();
      }
      await page.getByRole('button', { name: /^(Play next sound|Continue)$/ }).tap();
    }
    throw new Error('Lesson 13 did not offer a letter recall');
  });
});

for (const [locale, width] of [
  ['de', 390],
  ['ja', 320]
] as const) {
  test(`the ${locale} introduction keeps Play in the first viewport at ${width}px and 200% text`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await resetToHome(page);
    await installDeterministicAudioClock(page);
    await page.goto(`/${locale}/morse/learn/session?step=1`);
    await page.locator('.introduction').waitFor();
    await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
    await expect(page.locator('.introduction h1')).toHaveText('K');
    const listen = page.locator('.introduction .btn-primary');
    await expect(listen).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await listen.click();
    await expect(page.locator('.introduction .replay')).toBeEnabled();
  });
}

test('Back offers save and end without revealing the saved answer', async ({ page }) => {
  await resetToHome(page, 'Returning learner / populated history');
  await page.goto('/en/morse/learn');
  await page.getByRole('button', { name: 'Start lesson 2', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Meet R' })).toBeVisible();
  await page.evaluate(() => window.history.back());
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading', { name: 'End this guided session?' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'Meet R' })).toBeVisible();
  await page.evaluate(() => window.history.back());
  await dialog.getByRole('button', { name: 'Save & leave' }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.saved-sessions article h2')).toHaveText('Lesson 2: R');
  await expect(page.locator('.saved-sessions article')).toContainText('Prompt 1 of 14');
});

test('Forward after Save & leave resumes the saved prompt without creating a duplicate session', async ({
  page
}) => {
  await resetToHome(page);
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn');
  await page.getByRole('button', { name: 'Start lesson 1', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Meet K' })).toBeVisible();

  await page.getByRole('button', { name: 'Listen to K', exact: true }).click();
  const proceed = page.getByRole('button', { name: 'Continue', exact: true });
  await expect(proceed).toBeVisible({ timeout: 10_000 });
  await proceed.click();
  await expect(page.getByRole('heading', { name: 'Meet M' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Prompt 2 of 15' })).toBeVisible();

  await page.evaluate(() => window.history.back());
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading', { name: 'End this guided session?' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Save & leave', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.locator('.saved-sessions article')).toHaveCount(1);
  await expect(page.locator('.saved-sessions article')).toContainText('Prompt 2 of 15');

  await page.goForward();
  await expect(page).toHaveURL(/\/en\/morse\/learn\/session\?step=1$/);
  await expect(page.getByRole('heading', { name: 'Session paused' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Prompt 2 of 15' })).toBeVisible();

  await page.locator('.paused-banner').getByRole('button', { name: 'Resume session' }).click();
  await expect(page.getByRole('heading', { name: 'Meet M' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Session paused' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Prompt 2 of 15' })).toBeVisible();

  await page.goto('/en/morse/learn');
  await expect(page.locator('.saved-sessions article')).toHaveCount(1);
  await expect(page.locator('.saved-sessions article')).toContainText('Prompt 2 of 15');
  expect(
    (await readOwnedSessions(page)).filter((session) => session.mode === 'guided')
  ).toHaveLength(1);
});

test('coaching explains its scope at entry and on pause, and keeps each answer focused on the sound', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?review=KM');
  const policy = page.getByText(/No milestone is awarded/);
  await expect(policy).toBeVisible();
  await page.getByRole('button', { name: 'Begin round' }).click();
  await expect(page.locator('.phase-label')).toHaveText('Coaching');
  await page.getByRole('button', { name: 'Play sound' }).click();
  await page.getByRole('textbox', { name: 'Type your answer' }).fill('X');
  await expect(page.getByRole('button', { name: 'Your answer · X' })).toBeEnabled();
  await expect(page.getByRole('button', { name: /Correct sound/ })).toBeEnabled();
  await expect(policy).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Pause review' }).click();
  await expect(policy).toBeVisible();
});

test('a missed sound keeps its two playable answers and Continue together at 200% text', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?review=KM');
  await page.getByRole('button', { name: 'Begin round' }).click();
  await page.getByRole('button', { name: 'Play sound' }).click();
  await page.getByRole('textbox', { name: 'Type your answer' }).fill('X');
  const entered = page.getByRole('button', { name: 'Your answer · X' });
  const expected = page.getByRole('button', { name: /Correct sound/ });
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  await expect(entered).toBeEnabled();
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const [first, second, action] = await Promise.all(
      [entered, expected, next].map((control) => control.boundingBox())
    );
    if (!first || !second || !action) throw new Error('Missing feedback control');
    if (width === 320) {
      expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
      expect(second.x).toBeCloseTo(first.x);
    } else {
      expect(second.y).toBeCloseTo(first.y);
      expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
    }
    expect(second.height).toBeLessThan(160);
    const gap = action.y - (second.y + second.height);
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(gap).toBeLessThanOrEqual(25);
    await entered.click();
    await expect(entered).toHaveAttribute('aria-busy', 'false');
  }
  await next.click();
  await expect(page.getByRole('button', { name: 'Play sound' })).toBeEnabled();
});

for (const locale of ['en', 'de', 'ja', 'zh-Hans', 'zh-Hant']) {
  test(`feedback replay uses the whole visible button label in ${locale}`, async ({ page }) => {
    await resetToHome(page, 'Returning learner / populated history');
    await installDeterministicAudioClock(page);
    await page.goto(`/${locale}/morse/learn/session?review=KM`);
    const begin = page.locator('.review-panel .actions .btn-primary');
    await expect(begin).toBeVisible();
    await expect(page.getByRole('main')).toHaveCount(1);
    await begin.click();
    await page.locator('.recognition .start-button, .recognition .replay-button').first().click();
    await page.getByRole('textbox').fill('X');
    const sounds = page.locator('.sounds button');
    await expect(sounds).toHaveCount(2);
    for (const sound of await sounds.all()) {
      const label = (await sound.innerText()).trim();
      await expect(sound).toHaveAccessibleName(label);
      await expect(sound).toHaveAccessibleDescription(/\S/);
      await holdAudio(page);
      await page.getByRole('button', { name: label, exact: true }).press('Enter');
      await expect(sound).toHaveAttribute('aria-busy', 'true');
      await expect(sound).toHaveAccessibleName((await sound.innerText()).trim());
      await finishAudio(page);
      await expect(sound).toHaveAccessibleName(label);
    }
  });
}

test('mixed-check playback keeps sync recovery accessible without live announcements', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?check=KM');
  await holdAudio(page);
  await page.getByRole('button', { name: 'Start first-listen check' }).click();
  const playback = page.locator('.recognition .playback-state');
  await expect(playback).toBeVisible();

  const status = page.locator('.session-status');
  const link = status.getByRole('link');
  // Playback writes evidence. Keep the simulated account status in place when
  // the guest ledger publishes its asynchronous IndexedDB refresh.
  const sync = await page.evaluateHandle(async () => {
    const modulePath = '/src/lib/learning-sync.svelte.ts';
    const { learningSyncState, subscribeLearningSync } = await import(modulePath);
    const fixture = {
      owner: 'account:acceptance',
      pending: 0,
      syncing: false,
      error: null,
      rejected: 0
    };
    const apply = () => Object.assign(learningSyncState, fixture);
    const unsubscribe = subscribeLearningSync(apply);
    return {
      update(patch: object) {
        Object.assign(fixture, patch);
        apply();
      },
      unsubscribe
    };
  });
  for (const [change, name] of [
    [{ pending: 1 }, '1 change waiting to sync'],
    [{ pending: 2 }, '2 changes waiting to sync'],
    [{ syncing: true }, null],
    [{ syncing: false, error: 'TRAINING_SYNC_FAILED' }, 'Sync needs attention'],
    [{ error: null, pending: 0, rejected: 1 }, 'Sync needs attention']
  ] as const) {
    await sync.evaluate((fixture, patch) => fixture.update(patch), change);
    if (name) {
      await expect(link).toHaveAccessibleName(name);
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', '/en/settings#sync-storage');
      await expect(link).toHaveJSProperty('tabIndex', 0);
    } else {
      await expect(status.locator('aside')).toHaveCount(0);
    }
    await expect(
      status.locator('[aria-live], [role="status"], [role="alert"], [role="log"]')
    ).toHaveCount(0);
    await expect(playback).toBeVisible();
  }
  await sync.evaluate((fixture) => fixture.unsubscribe());
  await finishAudio(page);
});

test('a completed mixed check counts replayed and skipped targets in its first-listen total', async ({
  page
}) => {
  test.setTimeout(90_000);
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?check=K');
  await expect(page.getByText(/Only correct first listens earn credit/)).toBeVisible();
  await page.getByRole('button', { name: 'Start first-listen check' }).click();
  const answer = page.getByRole('textbox', { name: 'Type your answer' });
  await expect(answer).toBeEnabled();
  const checkpoint = (await readGuidedCheckpoint(page)) as GuidedCheckpoint;
  const prompts = checkpoint.state.prompts;
  expect(prompts).toHaveLength(14);

  const activeDocument = await page.evaluate(() => performance.timeOrigin);
  let targetCount = 0;
  for (const [index, prompt] of prompts.entries()) {
    await expect(
      page.getByRole('progressbar', { name: `Prompt ${index + 1} of 14` })
    ).toBeVisible();
    await expect(answer).toBeEnabled();
    const character = prompt.spec.expectedText;
    if (character === 'K') {
      targetCount++;
      if (targetCount === 1) {
        await page.getByRole('button', { name: 'Replay sound' }).click();
        await expect(answer).toBeEnabled();
        await expect(
          page.getByText(/Replayed · no first-listen credit for this sound/)
        ).toBeVisible();
      } else if (targetCount === 2) {
        await page.getByRole('button', { name: 'Skip', exact: true }).click();
        continue;
      }
    }
    await answer.fill(character);
  }
  await expect(page.getByRole('heading', { name: 'Check complete' })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(activeDocument);
  await expect(page.getByRole('heading', { name: 'Correct without replay' })).toBeVisible();
  const target = page
    .locator('.mixed-panel dl > div')
    .filter({ has: page.getByText('K', { exact: true }) });
  await expect(target.getByRole('definition')).toHaveText('8 of 10');
  await page.getByRole('button', { name: 'Finish for today' }).click();
  await expect(page).toHaveURL(/\/en\/morse\/progress$/);
});

test('only an interrupted first play offers a fresh check and keeps the old check closed', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?check=K');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect.poll(() => readGuidedCheckpoint(page)).toBeNull();
  await page.getByRole('button', { name: 'Start first-listen check' }).click();
  const answer = page.getByRole('textbox', { name: 'Type your answer' });
  await expect(answer).toBeEnabled();
  await page.getByRole('button', { name: 'Pause check' }).click();
  await expect(page.getByRole('button', { name: 'Restart check' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Resume check' }).last().click();
  await holdAudio(page);
  await page.getByRole('button', { name: 'Replay sound' }).click();
  await page.getByRole('button', { name: 'Pause check' }).click();
  await expect(page.getByRole('button', { name: 'Restart check' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Resume check' }).last().click();
  await finishAudio(page);
  await expect(answer).toBeEnabled();
  await holdAudio(page);
  await answer.fill('K');
  await expect(page.getByRole('progressbar', { name: 'Prompt 2 of 14' })).toBeVisible();
  await page.getByRole('button', { name: 'Pause check' }).click();
  await expect(page.getByText(/This check can no longer record a milestone/)).toBeVisible();
  const oldId = new URL(page.url()).searchParams.get('resume');
  expect(oldId).toBeTruthy();
  await finishAudio(page);
  await page.getByRole('button', { name: 'Restart check' }).click();
  await expect(answer).toBeEnabled();
  await expect(page.getByRole('progressbar', { name: 'Prompt 1 of 14' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('resume')).not.toEqual(oldId);
  await page.getByRole('button', { name: 'Pause check' }).click();
  await expect(page.getByRole('button', { name: 'Restart check' })).toHaveCount(0);
});

test('reloading a saved first listen warns before it loses milestone eligibility', async ({
  page,
  browserName
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?check=KM');
  const canUnload = () =>
    page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  const start = page.getByRole('button', { name: 'Start first-listen check' });
  await expect(start).toBeEnabled();
  expect(await canUnload()).toBe(true);
  await start.click();
  const answer = page.getByRole('textbox', { name: 'Type your answer' });
  await expect(answer).toBeEnabled();
  await expect
    .poll(() => readGuidedCheckpoint(page))
    .toMatchObject({ state: { phase: 'answering' } });
  const saving = page.getByText('Saving on this device…', { exact: true });
  await expect(saving).toBeHidden();
  expect(await canUnload()).toBe(false);

  // Dismissing a native tab-close prompt keeps this exact listen eligible.
  if (browserName === 'chromium') {
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    const warning = page.waitForEvent('dialog');
    const closing = page.close({ runBeforeUnload: true });
    const dialog = await warning;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    await closing;
    await expect(answer).toBeEnabled();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
    expect(await canUnload()).toBe(false);
  }

  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByText(/A first listen was interrupted/)).toBeVisible();
  await expect(saving).toBeHidden();
  expect(await canUnload()).toBe(true);
});

test('resuming an exposed mixed-check prompt warns before leaving and finishes without a milestone', async ({
  page
}) => {
  test.setTimeout(90_000);
  await resetToHome(page, 'Returning learner / populated history');
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?check=KM');
  await page.getByRole('button', { name: 'Start first-listen check' }).click();
  const answer = page.getByRole('textbox', { name: 'Type your answer' });
  await expect(answer).toBeEnabled();
  await page.getByRole('button', { name: 'Save & leave' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('This sound has already started.');
  await dialog.getByRole('button', { name: 'Keep checking' }).click();
  await expect(answer).toBeEnabled();
  await page.getByRole('button', { name: 'Save & leave' }).click();
  await dialog.getByRole('button', { name: 'Save & leave' }).click();
  await page.getByRole('link', { name: 'Resume check' }).click();
  await expect(page.getByText('A first listen was interrupted.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Continue for practice', exact: true }).last().click();
  await expect(
    page.getByText('Practice only. This check cannot record a milestone.')
  ).toBeVisible();
  const checkpoint = (await readGuidedCheckpoint(page)) as GuidedCheckpoint;
  for (const prompt of checkpoint.state.prompts) {
    await expect(answer).toBeEnabled();
    await answer.fill(prompt.spec.expectedText);
  }
  await expect(
    page.getByRole('heading', {
      name: `Finished all ${checkpoint.state.prompts.length} prompts`,
      exact: true
    })
  ).toBeVisible();
  await expect(
    page.getByText(/This check cannot establish proficiency or retention/)
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Check complete', exact: true })).toHaveCount(0);
});
