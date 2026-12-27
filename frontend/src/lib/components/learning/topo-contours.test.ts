import { describe, expect, it } from 'vitest';
import { generateTopoContours } from './topo-contours';

describe('generateTopoContours (Marching Squares)', () => {
  it('generates deterministic, smooth quadratic SVG isoline paths within bounds', () => {
    const width = 760;
    const height = 2400;
    const first = generateTopoContours(width, height, 9);
    const second = generateTopoContours(width, height, 9);

    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(20);
    expect(first.some((p) => p.d.endsWith('Z'))).toBe(true);
    expect(first.some((p) => p.isIndex)).toBe(true);

    for (const contour of first) {
      expect(contour.d.startsWith('M ')).toBe(true);
      expect(contour.d).toContain(' Q ');
      const coords = [...contour.d.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)];
      expect(coords.length).toBeGreaterThan(2);
      for (const [, rawX, rawY] of coords) {
        const x = Number(rawX);
        const y = Number(rawY);
        expect(x).toBeGreaterThanOrEqual(-0.5);
        expect(x).toBeLessThanOrEqual(width + 0.5);
        expect(y).toBeGreaterThanOrEqual(-0.5);
        expect(y).toBeLessThanOrEqual(height + 0.5);
      }
    }
  });

  it('produces distinct contour geometry across upper and lower map bands (no wallpaper tiling)', () => {
    const contours = generateTopoContours(760, 3200, 8);
    const upper = contours.filter((c) => {
      const m = c.d.match(/^M\s+[\d.]+\s+([\d.]+)/);
      return m ? Number(m[1]) < 1000 : false;
    });
    const lower = contours.filter((c) => {
      const m = c.d.match(/^M\s+[\d.]+\s+([\d.]+)/);
      return m ? Number(m[1]) > 2000 : false;
    });
    expect(upper.length).toBeGreaterThan(5);
    expect(lower.length).toBeGreaterThan(5);
  });
});
