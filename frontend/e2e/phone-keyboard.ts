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
  expect(rows.map((row) => row.map((key) => key.label).join(''))).toEqual([
    '1234567890',
    'QWERTYUIOP',
    'ASDFGHJKL',
    'ZXCVBNM,',
    './?'
  ]);

  const first = rows[0][0];
  const viewport = page.viewportSize()!;
  // Narrow phones use the documented 10%-column exception: maximize every
  // key to the available column width without reducing the 48px hit height.
  expect(first.width).toBeGreaterThanOrEqual(Math.min(44, viewport.width / 10) - 0.1);
  expect(first.x).toBeGreaterThanOrEqual(0);
  expect(rows[0][9].x + rows[0][9].width).toBeLessThanOrEqual(viewport.width + 0.5);

  // Fixed slots: equal key widths, shared row tops, centered QWERTY rows and 48px targets.
  for (const [index, row] of rows.entries()) {
    const stagger = index < 4 ? (10 - row.length) / 2 : 0;
    for (const [column, key] of row.entries()) {
      expect(Math.abs(key.x - first.x - (column + stagger) * first.width)).toBeLessThan(1);
      expect(Math.abs(key.width - first.width)).toBeLessThan(1);
      expect(key.height).toBe(first.height);
      expect(key.y).toBe(row[0].y);
      expect(key.height).toBeGreaterThanOrEqual(48);
    }
  }
  // The home row is centered over ten columns; the shorter bottom row steps
  // further right, so Z sits to the right of A.
  expect(rows[3][0].x).toBeGreaterThan(rows[2][0].x);
  for (const [index, row] of rows.entries()) {
    if (index > 0) expect(row[0].y).toBeGreaterThanOrEqual(rows[index - 1][0].y + 43.5);
  }

  // Class hooks keep the helper locale-independent.
  const space = keyboard.locator('.space');
  const backspace = keyboard.locator('.backspace');
  await expect(space).toBeVisible();
  expect((await space.boundingBox())!.width).toBeGreaterThanOrEqual(5 * first.width);
  expect((await backspace.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await expect(backspace).toBeVisible();
  expect((await space.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await backspace.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // One layer: no number/letter layer switch can change the deck's geometry.
  await expect(keyboard.locator('.layer')).toHaveCount(0);
  expect((await keyboard.boundingBox())!.height).toBeLessThanOrEqual(48 * 5 + 8);
}
