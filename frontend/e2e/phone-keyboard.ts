import { expect, type Locator, type Page } from '@playwright/test';

export function answerBoxAppearance(field: Locator) {
  return field.evaluate(async (element) => {
    // The focused border should have settled after switching to a fresh native input.
    await Promise.allSettled(
      element
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((transition) => transition.finished)
    );
    const { width, height, x, y } = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    // Firefox can report sub-pixel fractions for identical CSS boxes; one decimal
    // keeps the appearance comparison meaningful without hiding real differences.
    const round = (value: number) => Math.round(value * 10) / 10;
    return {
      width: round(width),
      height: round(height),
      x: round(x),
      documentY: Math.round(y + window.scrollY),
      font: [css.fontFamily, css.fontSize, css.fontWeight, css.lineHeight],
      border: css.border,
      radius: css.borderRadius,
      padding: css.padding,
      align: css.textAlign
    };
  });
}

/**
 * A phone keyboard is one layer: a digit strip, the three QWERTY letter rows and
 * one utility row holding the supported punctuation, Space and Backspace. Keys
 * keep a fixed slot and size so nothing moves between exercises or input modes.
 */
export async function expectPhoneQwerty(page: Page) {
  const keyboard = page.locator('.training-keyboard');
  await expect(keyboard.locator('.key-row')).toHaveCount(5);
  const rows = await keyboard.locator('.key-row').evaluateAll((elements) =>
    elements.map((row) =>
      Array.from(row.querySelectorAll<HTMLButtonElement>('.character'), (key) => {
        const { x, y, width, height } = key.getBoundingClientRect();
        return { label: key.textContent?.trim(), x, y, width, height };
      })
    )
  );
  expect(rows.slice(0, 4).map((row) => row.map((key) => key.label).join(''))).toEqual([
    '1234567890',
    'QWERTYUIOP',
    'ASDFGHJKL',
    'ZXCVBNM'
  ]);
  expect(rows[4].map((key) => key.label).join('')).toBe('.,/?');

  const first = rows[0][0];
  const viewport = page.viewportSize()!;
  expect(first.width).toBeGreaterThanOrEqual(Math.min(44, (viewport.width - 16) / 10) - 1);
  expect(first.x).toBeGreaterThanOrEqual(0);
  expect(rows[0][9].x + rows[0][9].width).toBeLessThanOrEqual(viewport.width + 0.5);

  // Fixed slots: equal key widths, shared row tops, QWERTY stagger and 44px targets.
  for (const [index, row] of rows.slice(0, 4).entries()) {
    const stagger = [0, 0, 0.5, 1.5][index];
    for (const [column, key] of row.entries()) {
      expect(Math.abs(key.x - first.x - (column + stagger) * first.width)).toBeLessThan(1);
      expect(Math.abs(key.width - first.width)).toBeLessThan(1);
      expect(key.y).toBe(row[0].y);
      expect(key.height).toBeGreaterThanOrEqual(44);
    }
  }
  for (const [index, row] of rows.entries()) {
    if (index > 0) expect(row[0].y).toBeGreaterThanOrEqual(rows[index - 1][0].y + 43.5);
  }

  // Class hooks keep the helper locale-independent.
  const space = keyboard.locator('.space');
  const backspace = keyboard.locator('.backspace');
  await expect(space).toBeVisible();
  await expect(backspace).toBeVisible();
  expect((await space.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await backspace.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // One layer: no number/letter layer switch can change the deck's geometry.
  await expect(keyboard.locator('.layer')).toHaveCount(0);
  expect((await keyboard.boundingBox())!.height).toBeLessThanOrEqual(48 * 5 + 8);
}
