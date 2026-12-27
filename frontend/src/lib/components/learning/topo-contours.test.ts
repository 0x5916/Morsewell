import { describe, expect, it } from 'vitest';
import { buildTrailLayout } from './course-trail';
import { generateTopoContours } from './topo-contours';

function extractPoints(d: string): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (const [, rawX, rawY] of d.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
    pts.push([Number(rawX), Number(rawY)]);
  }
  return pts;
}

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
      const coords = extractPoints(contour.d);
      expect(coords.length).toBeGreaterThan(2);
      for (const [x, y] of coords) {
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

  it('couples contour density directly to Koch terrain anchors and unoccupied spline crests', () => {
    const layout = buildTrailLayout(760, false);
    const first = generateTopoContours(
      layout.width,
      layout.totalHeight,
      11,
      layout.nodes,
      layout.terrainFeatures
    );
    const second = generateTopoContours(
      layout.width,
      layout.totalHeight,
      11,
      layout.nodes,
      layout.terrainFeatures
    );

    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(40);
    expect(first.some((p) => p.d.endsWith('Z'))).toBe(true);

    const allPoints = first.flatMap((c) => extractPoints(c.d));
    const countNear = (cx: number, cy: number, radius: number) => {
      const r2 = radius * radius;
      let count = 0;
      for (let i = 0; i < allPoints.length; i++) {
        const dx = allPoints[i][0] - cx;
        const dy = allPoints[i][1] - cy;
        if (dx * dx + dy * dy <= r2) count++;
      }
      return count;
    };

    const ridges = layout.nodes.filter((n) => n.tier === 'ridge');
    const breathers = layout.nodes.filter((n) => n.tier === 'breather');
    expect(ridges.length).toBeGreaterThanOrEqual(10);
    expect(breathers.length).toBeGreaterThanOrEqual(5);

    const avgRidgeDensity =
      ridges.reduce((sum, n) => sum + countNear(n.x, n.y, 95), 0) / ridges.length;
    const avgBreatherDensity =
      breathers.reduce((sum, n) => sum + countNear(n.x, n.y, 95), 0) / breathers.length;

    expect(avgRidgeDensity).toBeGreaterThan(avgBreatherDensity * 1.4);

    // Stage 1–2 above the fold maintains cohesive ambient contour texture comparable to Stage 6–7
    const stage12MaxY = layout.nodes[10].y;
    const stage67MinY = layout.nodes[29].y;
    const stage67MaxY = layout.nodes[38].y;
    const stage12Per1k =
      allPoints.filter(([, y]) => y <= stage12MaxY).length / (stage12MaxY / 1000);
    const stage67Per1k =
      allPoints.filter(([, y]) => y >= stage67MinY && y <= stage67MaxY).length /
      ((stage67MaxY - stage67MinY) / 1000);
    expect(stage12Per1k).toBeGreaterThan(stage67Per1k * 0.55);
  });

  it('generates distinct matching contours for different route seeds while staying deterministic per seed', () => {
    const layout0 = buildTrailLayout(760, false, 0);
    const layout1 = buildTrailLayout(760, false, 1);

    const contours0a = generateTopoContours(
      layout0.width,
      layout0.totalHeight,
      11,
      layout0.nodes,
      layout0.terrainFeatures,
      0
    );
    const contours0b = generateTopoContours(
      layout0.width,
      layout0.totalHeight,
      11,
      layout0.nodes,
      layout0.terrainFeatures,
      0
    );
    const contours1 = generateTopoContours(
      layout1.width,
      layout1.totalHeight,
      11,
      layout1.nodes,
      layout1.terrainFeatures,
      1
    );

    expect(contours0a).toEqual(contours0b);
    expect(contours1.length).toBeGreaterThan(40);
    expect(contours0a[0].d).not.toBe(contours1[0].d);
  });
});
