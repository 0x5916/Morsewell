import type { Locator } from '@playwright/test';

// Resolve CSS colors (including OKLab and color-mix) through the browser's sRGB canvas.
export function renderedColor(element: Locator, property = 'background-color') {
  return element.evaluate((node, property) => {
    const context = document.createElement('canvas').getContext('2d')!;
    const color = getComputedStyle(node).getPropertyValue(property).trim();
    if (!CSS.supports('color', color)) throw new Error(`Invalid ${property}: ${color}`);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    if (a !== 255) throw new Error(`Expected opaque ${property}, got ${color}`);
    return [r, g, b];
  }, property);
}
