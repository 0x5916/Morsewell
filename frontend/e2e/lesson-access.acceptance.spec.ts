import { expect, test } from '@playwright/test';
import de from '../messages/de.json' with { type: 'json' };
import en from '../messages/en.json' with { type: 'json' };
import { readGuidedCheckpoint, resetToHome } from './helpers';
import { installDeterministicAudioClock } from './audio-clock';
import { renderedColor } from './rendered-color';

test('a locked direct lesson URL shows recovery and preserves the course gate', async ({
  page
}) => {
  await resetToHome(page);
  await page.goto('/morse/learn/session?step=2');

  await expect(
    page.getByRole('heading', { name: 'Lesson 2 is not unlocked yet', level: 1 })
  ).toBeVisible();
  await expect(page.getByText('Complete the current guided lesson requirements')).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);

  await page.getByRole('link', { name: 'Back to Lessons' }).click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(page.getByRole('heading', { name: 'Learn', level: 1 })).toBeVisible();
  await expect(page.getByText('1 of 39 lessons unlocked')).toBeVisible();
});

test('a new learner sees the right prerequisite for each type of review', async ({ page }) => {
  await resetToHome(page);
  for (const [query, message, showTable] of [
    ['check=KM', en.mixed_needs_characters, true],
    ['review=KM', en.coaching_needs_characters, true],
    ['review=return', en.screening_needs_proficiency, false],
    ['check=KK', en.review_unavailable, false]
  ] as const) {
    await page.goto('/en/morse/learn/session?' + query);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('link', { name: en.review_unavailable_familiarize })).toHaveCount(
      showTable ? 1 : 0
    );
    await expect(page.getByRole('link', { name: en.home_all_lessons })).toBeVisible();
  }
});

test('guided access requirements stay focused on Learn while first-listen checks live in Progress', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await page.goto('/en/morse/learn');
  await expect(page.getByRole('button', { name: 'Start lesson 2', exact: true })).toBeVisible();
  await expect(page.locator('details.optional-check-disclosure')).toHaveCount(0);
  await expect(page.getByRole('link', { name: en.check_begin_explicit })).toHaveCount(0);
  const requirements = page.locator('.unlock-checks');
  await expect(requirements).toBeVisible();
  await expect(requirements.locator('.check-character')).toHaveText(['R']);
  await expect(requirements.getByText('0/12', { exact: true })).toBeVisible();
  await expect(requirements.getByText('0/2', { exact: true })).toBeVisible();
  await expect(requirements.locator('details')).toHaveCount(0);
  await expect(
    requirements.getByText(
      'Per new character: 12 answers across 2 guided sessions · ≥90% (last 20) · ≤1.5 s median.',
      { exact: true }
    )
  ).toBeVisible();

  await page.goto('/en/morse/progress?view=characters');
  await expect(page.locator('details.check-rules-disclosure > summary')).toHaveText(en.check_how);
  const kCard = page.locator('.character-evidence', { hasText: /^K\b/ });
  await kCard.locator('summary').click();
  await expect(kCard.getByText(en.learning_proficiency, { exact: true })).toBeVisible();
  await expect(kCard.getByText(en.learning_retention, { exact: true })).toBeVisible();
  await expect(kCard.locator('a[href*="check=K"]')).toBeVisible();
});

test('recent activity and character mastery lead Progress without duplicating Learn actions', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await page.goto('/en/morse/progress');
  const activity = page.getByRole('region', { name: 'Recent activity summary' });
  const mastery = page.getByRole('heading', { name: en.progress_mastery_snapshot_title });
  await expect(activity).toBeVisible();
  await expect(mastery).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start lesson 2' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: en.check_begin_explicit })).toHaveCount(0);
  expect((await activity.boundingBox())!.y).toBeLessThan((await mastery.boundingBox())!.y);
  await expect(page.locator('.mastery-tile .mastery-glyph')).toHaveText(['K', 'M', 'R']);
});

test('a first guided introduction keeps the unlock breakdown and directs a one-sound learner to a second sound', async ({
  page
}) => {
  await resetToHome(page);
  await installDeterministicAudioClock(page);
  await page.goto('/en/morse/learn/session?step=1');
  await page.getByRole('button', { name: 'Listen to K', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
  await page.goto('/en/morse/learn');
  const requirements = page.locator('.unlock-checks');
  await expect(requirements).toBeVisible();
  await expect(requirements.locator('.check-character')).toHaveText(['K', 'M']);
  await page.goto('/en/morse/progress?view=characters');
  const record = page.locator('.character-evidence');
  await record.locator('summary').click();
  await expect(record).toContainText('No mixed check yet at this speed');
  await expect(record).toContainText('Hear one more character to start a mixed check.');
  await expect(record.locator('a[href*="check="]')).toHaveCount(0);
  await expect(record.getByRole('link')).toHaveAttribute('href', /\/morse$/);
});

test.describe('guided-session phone header', () => {
  test.use({ hasTouch: true });
  for (const [locale, labels] of Object.entries({ en, de })) {
    for (const width of [320, 390]) {
      test(`fits labels and separates touch targets at ${width}px (${locale})`, async ({
        page
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await resetToHome(page);
        await page.goto(`/${locale}/morse/learn/session?step=1`);
        const header = page.locator('.session-header');
        const buttons = header.getByRole('button');
        await expect(buttons).toHaveCount(3);
        const save = header.getByRole('button', { name: labels.session_save_leave, exact: true });
        const pause = header.getByRole('button', { name: labels.lesson_pause, exact: true });
        const progress = header.getByRole('progressbar');
        const readout = progress.locator('.progress-readout');
        await expect(readout).toHaveText(/^\s*1\s*\/\s*[1-9]\d*\s*$/);
        await expect(readout).toBeInViewport({ ratio: 1 });
        const countUnobscured = await readout.locator('span').evaluateAll((parts) =>
          parts.every((part) => {
            const { left, top, width, height } = part.getBoundingClientRect();
            return part.contains(document.elementFromPoint(left + width / 2, top + height / 2));
          })
        );
        expect(countUnobscured).toBe(true);

        const boxes = await buttons.evaluateAll((controls) =>
          controls.map((control) => {
            const { left, right, top, bottom, width, height } = control.getBoundingClientRect();
            return { left, right, top, bottom, width, height };
          })
        );
        for (const box of boxes) {
          expect(box.width).toBeGreaterThanOrEqual(43.99);
          expect(box.height).toBeGreaterThanOrEqual(43.99);
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(width);
        }
        const [, saveBox, pauseBox] = boxes;
        const gap = Math.max(pauseBox.left - saveBox.right, pauseBox.top - saveBox.bottom);
        expect(gap).toBeGreaterThanOrEqual(7.99);
        const labelInset = await save.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const text = range.getBoundingClientRect();
          return Math.min(
            text.left - box.left,
            box.right - text.right,
            text.top - box.top,
            box.bottom - text.bottom
          );
        });
        expect(labelInset).toBeGreaterThanOrEqual(-0.01);

        await pause.tap();
        await expect(page.getByRole('heading', { name: labels.lesson_paused })).toBeVisible();
        await header.getByRole('button', { name: labels.lesson_resume }).tap();
        await expect(pause).toBeVisible();
        await expect(page.getByRole('heading', { name: labels.lesson_paused })).toHaveCount(0);
      });
    }
  }
});

test('an unlocked lesson starts, saves, and restores its checkpoint', async ({ page }) => {
  await installDeterministicAudioClock(page);
  await resetToHome(page);
  await page.goto('/morse/learn/session?step=1');

  await expect
    .poll(async () => (await readGuidedCheckpoint(page)) !== null, { timeout: 10_000 })
    .toBe(true);
  const started = (await readGuidedCheckpoint(page)) as {
    id: string;
    record: { step: number };
    state: { currentPromptIndex: number };
  };
  expect(started.record.step).toBe(1);

  await page.getByRole('button', { name: 'Save & leave' }).click();
  await page.waitForURL('**/en/morse/learn');
  await expect(page.getByRole('link', { name: 'Resume lesson' })).toBeVisible();

  await page.getByRole('link', { name: 'Resume lesson' }).click();
  await expect
    .poll(async () => (await readGuidedCheckpoint(page)) !== null, { timeout: 10_000 })
    .toBe(true);
  const restored = (await readGuidedCheckpoint(page)) as {
    id: string;
    record: { step: number };
    state: { currentPromptIndex: number };
  };
  expect(restored.id).toBe(started.id);
  expect(restored.record.step).toBe(started.record.step);
  expect(restored.state.currentPromptIndex).toBe(started.state.currentPromptIndex);
});

test('the returning fixture unlocks and starts Lesson 2 directly', async ({ page }) => {
  await installDeterministicAudioClock(page);
  await resetToHome(page, 'Returning learner / populated history');
  await page.goto('/morse/learn/session?step=2');

  await expect(page.getByRole('heading', { name: 'Lesson 2 is not unlocked yet' })).toHaveCount(0);
  await expect
    .poll(async () => (await readGuidedCheckpoint(page)) !== null, { timeout: 10_000 })
    .toBe(true);
  const checkpoint = (await readGuidedCheckpoint(page)) as { record: { step: number } };
  expect(checkpoint.record.step).toBe(2);
});

function relativeLuminance([r, g, b]: number[]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fg: number[], bg: number[]): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Topographic Trail Map renders all 39 waypoints, previews locked nodes in Cockpit, and switches unlocked lessons', async ({
  page,
  browserName
}) => {
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  await resetToHome(page, 'Returning learner / populated history');
  await page.goto('/en/morse/learn');

  await expect(page.locator('.stage-divider')).toHaveCount(7);
  await expect(page.locator('.spline-segment')).toHaveCount(38);
  const nodes = page.locator('.trail-node');
  await expect(nodes).toHaveCount(39);

  const lesson1 = page.locator('.trail-node[data-step="1"]');
  const lesson2 = page.locator('.trail-node[data-step="2"]');
  const lesson3 = page.locator('.trail-node[data-step="3"]');
  const lesson14 = page.locator('.trail-node[data-step="14"]');
  const cockpit = page.locator('.lesson-cockpit');

  await expect(lesson1).toHaveAttribute('data-state', 'unlocked');
  await expect(lesson1).toHaveAccessibleName('Lesson 1: K, M, Guided target met');
  await expect(lesson1.locator('.node-rim-badge.is-stable')).toHaveCount(1);

  await expect(lesson2).toHaveAttribute('data-state', 'current');
  await expect(lesson2).toHaveAttribute('aria-current', 'step');
  await expect(lesson2).toHaveAccessibleName('Lesson 2: Adds R, Current lesson');
  await expect(lesson2.locator('.progress-ring')).toHaveCount(1);
  // Active lesson at 0/12 shows quiet muted track + start cap, NOT a full jade ring or progress arc.
  await expect(lesson2).toHaveAttribute('data-progress', '0');
  await expect(lesson2.locator('.progress-ring-track')).toHaveCount(1);
  await expect(lesson2.locator('.progress-ring-start-cap')).toHaveCount(1);
  await expect(lesson2.locator('.progress-ring-arc')).toHaveCount(0);

  await expect(lesson3).toHaveAttribute('data-state', 'next');
  await expect(lesson3).toHaveAccessibleName('Lesson 3: Adds S, Locked');

  await expect(lesson14).toHaveAttribute('data-state', 'locked');
  await expect(lesson14).toHaveAccessibleName('Lesson 14: Adds J, Locked');

  // Desktop Cockpit shows always-expanded unlock requirements and course progress.
  await expect(
    cockpit.getByRole('heading', { name: 'Unlock Lesson 3: S', level: 3 })
  ).toBeVisible();
  await expect(cockpit.getByText('2 of 39 lessons unlocked')).toBeVisible();

  // Clicking a locked waypoint previews it in the Cockpit without unlocking or navigating,
  // and highlights the locked circle with a neutral outline (not jade --accent).
  await lesson14.click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(cockpit.getByRole('heading', { name: 'Lesson 14: Adds J', level: 2 })).toBeVisible();
  await expect(cockpit.getByText('Locked · Unlock Lesson 13 first')).toBeVisible();
  await expect(cockpit.locator('.cockpit-terrain-note')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const disc = document.querySelector<HTMLElement>(
          '.trail-node[data-step="14"].is-selected .node-disc'
        )!;
        const probe = document.createElement('div');
        probe.style.borderColor = 'var(--text-primary)';
        probe.style.color = 'var(--accent)';
        document.body.appendChild(probe);
        const expectedNeutral = getComputedStyle(probe).borderColor;
        const accent = getComputedStyle(probe).color;
        probe.remove();
        const actualBorder = getComputedStyle(disc).borderTopColor;
        return actualBorder === expectedNeutral && actualBorder !== accent;
      })
    )
    .toBe(true);

  // Clicking locked ridge milestones renders the quiet audio-first Cockpit terrain context line.
  const lesson12 = page.locator('.trail-node[data-step="12"]');
  await lesson12.click();
  await expect(cockpit.getByRole('heading', { name: 'Lesson 12: Adds .', level: 2 })).toBeVisible();
  await expect(cockpit.locator('.cockpit-terrain-note')).toHaveText(
    'Steep climb · First punctuation'
  );

  const lesson17 = page.locator('.trail-node[data-step="17"]');
  await lesson17.click();
  await expect(cockpit.getByRole('heading', { name: 'Lesson 17: Adds 0', level: 2 })).toBeVisible();
  await expect(cockpit.locator('.cockpit-terrain-note')).toHaveText('Steep climb · First digit');

  const lesson27 = page.locator('.trail-node[data-step="27"]');
  await lesson27.click();
  await expect(cockpit.getByRole('heading', { name: 'Lesson 27: Adds H', level: 2 })).toBeVisible();
  await expect(cockpit.locator('.cockpit-terrain-note')).toContainText(
    /^Steep climb · Similar cadence to [5S]$/
  );

  const returnBtn = cockpit.getByRole('button', { name: 'Go to Lesson 2', exact: true });
  await expect(returnBtn).toBeVisible();
  await returnBtn.click();
  await expect(cockpit.getByRole('button', { name: 'Start lesson 2', exact: true })).toBeVisible();

  // Keyboard navigation shows focus-visible ring and previews locked node without launching on Enter.
  await lesson2.focus();
  await page.keyboard.press(tab);
  await expect(lesson3).toBeFocused();
  await expect(lesson3).toHaveCSS('outline-style', 'solid');
  await expect(cockpit.getByRole('heading', { name: 'Lesson 3: Adds S', level: 2 })).toBeVisible();
  await expect(cockpit.getByText('Locked · Unlock Lesson 2 first')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);

  // Clicking an unlocked past waypoint updates the Cockpit CTA and launches on CTA click.
  await lesson1.click();
  await expect(page).toHaveURL(/\/en\/morse\/learn$/);
  await expect(cockpit.getByRole('heading', { name: 'Lesson 1: K, M', level: 2 })).toBeVisible();
  const practiceBtn = cockpit.getByRole('button', { name: 'Practice lesson 1', exact: true });
  await expect(practiceBtn).toBeVisible();
  await practiceBtn.click();
  await expect(page).toHaveURL(/\/en\/morse\/learn\/session\?step=1$/);
});

test('Topographic Trail Map preserves desktop sticky cockpit, mobile targets, zoom reflow, and WCAG AA contrast across all 4 palettes', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/morse/learn');
  await expect(page.locator('.trail-node')).toHaveCount(39);

  // Desktop: 0px horizontal overflow, trail left of sticky cockpit, curved S-wave geometry.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
  const trailBox = (await page.locator('.course-trail-column').boundingBox())!;
  const cockpitBox = (await page.locator('.lesson-cockpit').boundingBox())!;
  expect(trailBox.x + trailBox.width).toBeLessThanOrEqual(cockpitBox.x + 1);
  await expect(page.locator('.lesson-cockpit')).toHaveCSS('position', 'sticky');

  const canvasAudit = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('.trail-canvas')!;
    const canvasRect = canvas.getBoundingClientRect();
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('.trail-node')).map((el) => {
      const disc = el.querySelector<HTMLElement>('.node-disc') ?? el;
      const r = disc.getBoundingClientRect();
      return {
        step: Number(el.dataset.step),
        tier: el.dataset.tier,
        cxPct: ((r.left + r.width / 2 - canvasRect.left) / canvasRect.width) * 100,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height
      };
    });
    const labels = Array.from(document.querySelectorAll<HTMLElement>('.trail-label')).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        side: el.dataset.labelSide,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom
      };
    });
    const clipped = labels.filter(
      (l) => l.left < canvasRect.left - 1 || l.right > canvasRect.right + 1
    );
    const overlaps = labels.filter((l) =>
      nodes.some(
        (n) =>
          l.left < n.right - 1 &&
          l.right > n.left + 1 &&
          l.top < n.bottom - 1 &&
          l.bottom > n.top + 1
      )
    );
    return {
      minPct: Math.min(...nodes.map((n) => n.cxPct)),
      maxPct: Math.max(...nodes.map((n) => n.cxPct)),
      leftCount: labels.filter((l) => l.side === 'left').length,
      rightCount: labels.filter((l) => l.side === 'right').length,
      clippedCount: clipped.length,
      overlapCount: overlaps.length,
      breatherWidth: nodes.find((n) => n.tier === 'breather')!.width,
      ridgeWidth: nodes.find((n) => n.tier === 'ridge')!.width
    };
  });
  expect(canvasAudit.minPct).toBeLessThanOrEqual(24);
  expect(canvasAudit.maxPct).toBeGreaterThanOrEqual(76);
  expect(canvasAudit.leftCount).toBeGreaterThan(8);
  expect(canvasAudit.rightCount).toBeGreaterThan(8);
  expect(canvasAudit.clippedCount).toBe(0);
  expect(canvasAudit.overlapCount).toBe(0);
  expect(canvasAudit.breatherWidth).toBeLessThan(canvasAudit.ridgeWidth);
  await expect(page.locator('.ridge-ring')).toHaveCount(0);

  // WCAG AA contrast (>= 4.5:1) for unlocked, current, next, and locked waypoints across all 4 palettes.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const palettes = [
    ['light', 'neutral'],
    ['dark', 'neutral'],
    ['dark', 'warm'],
    ['light', 'cool']
  ] as const;
  for (const [theme, palette] of palettes) {
    await page.evaluate(
      ([t, p]) => {
        localStorage.setItem('theme', t);
        localStorage.setItem('palette', p);
      },
      [theme, palette]
    );
    await page.reload();
    await expect(page.locator('.trail-node')).toHaveCount(39);
    for (const [label, step] of [
      ['unlocked', 1],
      ['current', 2],
      ['next', 3],
      ['locked', 14]
    ] as const) {
      const disc = page.locator(`.trail-node[data-step="${step}"] .node-disc`);
      const fg = await renderedColor(disc, 'color');
      const bg = await renderedColor(disc, 'background-color');
      expect(
        contrastRatio(fg, bg),
        `${theme}/${palette} ${label} waypoint contrast`
      ).toBeGreaterThanOrEqual(4.5);
    }
  }

  // Mobile 375px: Cockpit above trail, collapsible disclosure closed, 0px overflow, every node >= 44x44px.
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator('.trail-canvas')).toHaveClass(/is-compact/);
  await expect(page.locator('details.unlock-checks')).toHaveJSProperty('open', false);
  const mobileCockpit = (await page.locator('.lesson-cockpit').boundingBox())!;
  const mobileTrail = (await page.locator('.course-trail-column').boundingBox())!;
  expect(mobileCockpit.y + mobileCockpit.height).toBeLessThanOrEqual(mobileTrail.y + 1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
  const mobileBoxes = await page.locator('.trail-node').evaluateAll((nodes) =>
    nodes.map((el) => {
      const { width, height } = el.getBoundingClientRect();
      return { width, height };
    })
  );
  expect(mobileBoxes).toHaveLength(39);
  for (const box of mobileBoxes) {
    expect(box.width).toBeGreaterThanOrEqual(43.99);
    expect(box.height).toBeGreaterThanOrEqual(43.99);
  }
  const mobileAudit = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('.trail-canvas')!;
    const canvasRect = canvas.getBoundingClientRect();
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('.trail-node')).map((el) => {
      const disc = el.querySelector<HTMLElement>('.node-disc') ?? el;
      const r = disc.getBoundingClientRect();
      return {
        cxPct: ((r.left + r.width / 2 - canvasRect.left) / canvasRect.width) * 100,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom
      };
    });
    const labels = Array.from(document.querySelectorAll<HTMLElement>('.trail-label')).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        side: el.dataset.labelSide,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom
      };
    });
    return {
      minPct: Math.min(...nodes.map((n) => n.cxPct)),
      maxPct: Math.max(...nodes.map((n) => n.cxPct)),
      leftCount: labels.filter((l) => l.side === 'left').length,
      rightCount: labels.filter((l) => l.side === 'right').length,
      clippedCount: labels.filter(
        (l) => l.left < canvasRect.left - 1 || l.right > canvasRect.right + 1
      ).length,
      overlapCount: labels.filter((l) =>
        nodes.some(
          (n) =>
            l.left < n.right - 1 &&
            l.right > n.left + 1 &&
            l.top < n.bottom - 1 &&
            l.bottom > n.top + 1
        )
      ).length
    };
  });
  expect(mobileAudit.minPct).toBeLessThanOrEqual(26);
  expect(mobileAudit.maxPct).toBeGreaterThanOrEqual(74);
  expect(mobileAudit.leftCount).toBeGreaterThan(8);
  expect(mobileAudit.rightCount).toBeGreaterThan(8);
  expect(mobileAudit.clippedCount).toBe(0);
  expect(mobileAudit.overlapCount).toBe(0);

  // Narrow mobile 320px at 100% text zoom: 0px overflow and zero label clipping.
  await page.setViewportSize({ width: 320, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const canvasRect = document
          .querySelector<HTMLElement>('.trail-canvas')!
          .getBoundingClientRect();
        return Array.from(document.querySelectorAll<HTMLElement>('.trail-label'))
          .map((el, idx) => {
            const r = el.getBoundingClientRect();
            return {
              step: idx + 1,
              side: el.dataset.labelSide,
              text: el.textContent?.trim().replace(/\s+/g, ' '),
              overL: +(canvasRect.left - r.left).toFixed(1),
              overR: +(r.right - canvasRect.right).toFixed(1)
            };
          })
          .filter((item) => item.overL > 1 || item.overR > 1);
      })
    )
    .toEqual([]);

  // Mobile 375px at 200% text zoom: 0px overflow.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
});

test('New route regenerates the comfort trail deterministically, preserves selection, persists in localStorage, and keeps contrast & touch targets', async ({
  page
}) => {
  await resetToHome(page, 'Returning learner / populated history');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/morse/learn');

  const canvas = page.locator('.trail-canvas');
  const firstSegment = page.locator('.spline-segment').first();
  const newRouteBtn = page.getByRole('button', {
    name: en.learn_new_route_aria,
    exact: true
  });

  await expect(canvas).toHaveAttribute('data-route-seed', '0');
  await expect(newRouteBtn).toBeVisible();
  await expect(newRouteBtn).toContainText(en.learn_new_route);
  const btnBox = (await newRouteBtn.boundingBox())!;
  expect(btnBox.height).toBeGreaterThanOrEqual(43.99);

  // Inspect a locked node first so we verify selection stays intact across route regeneration.
  await page.locator('.trail-node[data-step="12"]').click();
  await expect(
    page.locator('.lesson-cockpit').getByRole('heading', { name: 'Lesson 12: Adds .', level: 2 })
  ).toBeVisible();

  const seed0Path = await firstSegment.getAttribute('d');
  await newRouteBtn.click();
  await expect(canvas).toHaveAttribute('data-route-seed', '1');
  const seed1Path = await firstSegment.getAttribute('d');
  expect(seed1Path).not.toBe(seed0Path);

  // Selected lesson remains intact after regenerating the route.
  await expect(
    page.locator('.lesson-cockpit').getByRole('heading', { name: 'Lesson 12: Adds .', level: 2 })
  ).toBeVisible();

  // Persisted seed survives reload and renders identical SVG path deterministically.
  expect(await page.evaluate(() => localStorage.getItem('morsewell.learn.routeSeed'))).toBe('1');
  await page.reload();
  await expect(canvas).toHaveAttribute('data-route-seed', '1');
  await expect(firstSegment).toHaveAttribute('d', seed1Path!);

  // Clicking New route again rolls deterministically to seed 2 with zero overflow or label clipping.
  await newRouteBtn.click();
  await expect(canvas).toHaveAttribute('data-route-seed', '2');
  const seed2Path = await firstSegment.getAttribute('d');
  expect(seed2Path).not.toBe(seed1Path);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);

  // Keyboard focus visibility on New route button.
  await newRouteBtn.focus();
  await expect(newRouteBtn).toBeFocused();

  // New route is borderless and transparent at rest (quiet inline text+icon action).
  await expect(newRouteBtn).toHaveCSS('border-top-width', '0px');
  await expect(newRouteBtn).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  // WCAG AA contrast (>= 4.5:1) on borderless New route action against Cockpit canvas across all 4 palettes.
  for (const [theme, palette] of [
    ['light', 'neutral'],
    ['dark', 'neutral'],
    ['dark', 'warm'],
    ['light', 'cool']
  ] as const) {
    await page.evaluate(
      ([t, p]) => {
        localStorage.setItem('theme', t);
        localStorage.setItem('palette', p);
      },
      [theme, palette]
    );
    await page.reload();
    const fg = await renderedColor(newRouteBtn, 'color');
    const bg = await renderedColor(page.locator('body'), 'background-color');
    expect(
      contrastRatio(fg, bg),
      `${theme}/${palette} New route button contrast`
    ).toBeGreaterThanOrEqual(4.5);
  }

  // Mobile 375px with rerolled seed: 0px overflow and >= 44px New route touch target.
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(canvas).toHaveClass(/is-compact/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
  const mobileBtnBox = (await newRouteBtn.boundingBox())!;
  expect(mobileBtnBox.height).toBeGreaterThanOrEqual(43.99);
});
