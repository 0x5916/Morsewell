import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROUTE_SEED,
  buildTrailLayout,
  hasPolylineSelfIntersection,
  minNonAdjacentSplineClearance,
  nextRouteSeed,
  normalizeRouteSeed,
  trailPhysicsForViewport,
  type LabelRect,
  type Point2D
} from './trail-geometry';

function pointRectDist(px: number, py: number, rect: LabelRect): number {
  const dx = px < rect.left ? rect.left - px : px > rect.right ? px - rect.right : 0;
  const dy = py < rect.top ? rect.top - py : py > rect.bottom ? py - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

function rectGap(a: LabelRect, b: LabelRect): number {
  const dx = Math.max(0, a.left - b.right, b.left - a.right);
  const dy = Math.max(0, a.top - b.bottom, b.top - a.bottom);
  return Math.hypot(dx, dy);
}

const layoutCache = new Map<string, ReturnType<typeof buildTrailLayout>>();

function getTrailLayout(width: number, compact: boolean, seed: number) {
  const key = `${width}:${compact ? '1' : '0'}:${seed}`;
  let layout = layoutCache.get(key);
  if (!layout) {
    layout = buildTrailLayout(width, compact, seed);
    layoutCache.set(key, layout);
  }
  return layout;
}

describe('trail-geometry (curvature-space G2 comfort curve engine)', () => {
  it('normalizes and cycles route seeds deterministically', () => {
    expect(normalizeRouteSeed(undefined)).toBe(DEFAULT_ROUTE_SEED);
    expect(normalizeRouteSeed(-5)).toBe(DEFAULT_ROUTE_SEED);
    expect(normalizeRouteSeed('abc')).toBe(DEFAULT_ROUTE_SEED);
    expect(normalizeRouteSeed('42')).toBe(42);
    expect(normalizeRouteSeed(7.9)).toBe(7);
    expect(nextRouteSeed(0)).toBe(1);
    expect(nextRouteSeed(9999)).toBe(0);
  });

  it('enforces peak curvature <= kappaMax, zero self-intersections, and strict loop & node clearance across seeds 0..19 on desktop and mobile', () => {
    const viewports = [
      [920, false],
      [720, false],
      [375, true],
      [343, true],
      [320, true],
      [288, true]
    ] as const;

    for (const [width, compact] of viewports) {
      const physics = trailPhysicsForViewport(compact, width);
      const signatures = new Set<string>();

      for (let seed = 0; seed < 20; seed++) {
        const layout = getTrailLayout(width, compact, seed);

        expect(layout.seed).toBe(seed);
        expect(layout.nodes).toHaveLength(39);
        expect(layout.segments).toHaveLength(38);
        expect(layout.dividers).toHaveLength(7);

        // Peak analytical curvature on emitted Hermite cubic Bézier curve obeys <= kappaMax
        expect(layout.maxCurvature, `width=${width} seed=${seed} maxCurvature`).toBeLessThanOrEqual(
          physics.kappaMax + 1e-6
        );
        expect(
          layout.minBendRadius,
          `width=${width} seed=${seed} minBendRadius`
        ).toBeGreaterThanOrEqual(physics.minBendRadius - 0.1);

        // Zero self-intersections along the dense sampled route
        expect(
          hasPolylineSelfIntersection(layout.splineSamples),
          `width=${width} seed=${seed} self-intersection`
        ).toBe(false);

        // Strict non-adjacent loop-to-loop clearance (>= 96px desktop, >= 76px mobile)
        const loopClearance = minNonAdjacentSplineClearance(
          layout.splineSamples,
          2.5 * physics.minBendRadius
        );
        expect(loopClearance, `width=${width} seed=${seed} loopClearance`).toBeGreaterThanOrEqual(
          physics.minLoopClearance - 1
        );

        // Strict minimum Euclidean node-to-node clearance across all 39 lessons
        let minPairDist = Infinity;
        for (let i = 0; i < layout.nodes.length; i++) {
          for (let j = i + 1; j < layout.nodes.length; j++) {
            const a: Point2D = layout.nodes[i];
            const b: Point2D = layout.nodes[j];
            const d = Math.hypot(b.x - a.x, b.y - a.y);
            if (d < minPairDist) minPairDist = d;
          }
        }
        expect(minPairDist, `width=${width} seed=${seed} minPairDist`).toBeGreaterThanOrEqual(
          physics.minNodeClearance - 1
        );

        // Full canvas horizontal sweep within soft margins
        const nodeXPcts = layout.nodes.map((n) => n.xPct);
        expect(Math.min(...nodeXPcts), `width=${width} seed=${seed} minNodeX`).toBeLessThanOrEqual(
          compact ? 25 : 23
        );
        expect(
          Math.max(...nodeXPcts),
          `width=${width} seed=${seed} maxNodeX`
        ).toBeGreaterThanOrEqual(compact ? 75 : 77);

        // Track route fingerprint to verify distinct seeds generate distinct routes
        const sig = layout.nodes
          .filter((_, idx) => idx % 4 === 0)
          .map((n) => `${Math.round(n.x / 8)},${Math.round(n.y / 8)}`)
          .join('|');
        signatures.add(sig);
      }

      // Every seed in 0..19 yields a genuinely distinct route geometry
      expect(signatures.size, `width=${width} distinct seed routes`).toBe(20);
    }
  }, 30_000);

  it('is 100% deterministic for the same seed and produces clearly different routes across seeds', () => {
    for (const [width, compact] of [
      [920, false],
      [375, true]
    ] as const) {
      const a1 = buildTrailLayout(width, compact, 0);
      const a2 = buildTrailLayout(width, compact, 0);
      const b1 = buildTrailLayout(width, compact, 1);
      const b2 = buildTrailLayout(width, compact, 1);

      expect(a1).toEqual(a2);
      expect(b1).toEqual(b2);
      expect(a1.segments[0].d).not.toBe(b1.segments[0].d);

      const meanDelta =
        a1.nodes.reduce(
          (sum, n, idx) => sum + Math.hypot(n.x - b1.nodes[idx].x, n.y - b1.nodes[idx].y),
          0
        ) / a1.nodes.length;
      expect(meanDelta).toBeGreaterThan(40);
    }
  });

  it('anchors every Stage 2..7 marker strictly at the exact arc-length midpoint between Stage k and Stage k+1, clears the trail spline, nodes, and lesson labels, and respects vertical ordering across seeds 0..19', () => {
    for (const [width, compact] of [
      [920, false],
      [720, false],
      [375, true],
      [343, true],
      [320, true],
      [288, true]
    ] as const) {
      for (let seed = 0; seed < 20; seed++) {
        const layout = getTrailLayout(width, compact, seed);

        expect(layout.dividers[0].isFirst).toBe(true);
        expect(layout.dividers[0].stage.number).toBe(1);
        expect(layout.dividers[0].y).toBeLessThan(layout.nodes[0].y);

        // Every stage marker box (Stage 1..7) must stay strictly clear of every lesson label box
        const minLabelGap = compact ? 1 : 8;
        for (const div of layout.dividers) {
          for (const node of layout.nodes) {
            const gap = rectGap(div.labelRect, node.labelRect);
            expect(
              gap,
              `width=${width} seed=${seed} stage ${div.stage.number} vs lesson ${node.step} label`
            ).toBeGreaterThanOrEqual(minLabelGap);
          }
        }

        const minSplineGap = compact ? (width >= 343 ? 8 : 5) : 12;
        const minNodeGap = compact ? 6 : 8;

        for (let i = 1; i < layout.dividers.length; i++) {
          const div = layout.dividers[i];
          const prevNode = layout.nodes[div.stage.startStep - 2];
          const nextNode = layout.nodes[div.stage.startStep - 1];
          const expectedMidS = (prevNode.arcLength + nextNode.arcLength) * 0.5;

          expect(div.isFirst).toBe(false);
          expect(
            div.arcLength,
            `width=${width} seed=${seed} stage ${div.stage.number}`
          ).toBeCloseTo(expectedMidS, 3);
          expect(div.arcLength).toBeGreaterThan(prevNode.arcLength);
          expect(div.arcLength).toBeLessThan(nextNode.arcLength);

          // Stay strictly within horizontal canvas margins
          expect(
            div.labelRect.left,
            `width=${width} seed=${seed} stage ${div.stage.number} left`
          ).toBeGreaterThanOrEqual(0);
          expect(
            div.labelRect.right,
            `width=${width} seed=${seed} stage ${div.stage.number} right`
          ).toBeLessThanOrEqual(width);

          // Strict vertical ordering: Stage k+1 marker always sits cleanly below Stage k's last
          // lesson (both node center and label midpoint) and above Stage k+1's first lesson.
          const prevLabelMidY = (prevNode.labelRect.top + prevNode.labelRect.bottom) * 0.5;
          const nextLabelMidY = (nextNode.labelRect.top + nextNode.labelRect.bottom) * 0.5;
          expect(
            div.y,
            `width=${width} seed=${seed} stage ${div.stage.number} below prev node`
          ).toBeGreaterThan(prevNode.y);
          expect(
            div.y,
            `width=${width} seed=${seed} stage ${div.stage.number} below prev label mid`
          ).toBeGreaterThan(prevLabelMidY);
          expect(
            div.y,
            `width=${width} seed=${seed} stage ${div.stage.number} above next node`
          ).toBeLessThan(nextNode.y);
          expect(
            div.y,
            `width=${width} seed=${seed} stage ${div.stage.number} above next label mid`
          ).toBeLessThan(nextLabelMidY);

          // Strict clearance from the sampled trail spline itself (never grazing/crossing the curve)
          let minSpDist = Infinity;
          for (const sp of layout.splineSamples) {
            const d = pointRectDist(sp.x, sp.y, div.labelRect);
            if (d < minSpDist) minSpDist = d;
          }
          expect(
            minSpDist,
            `width=${width} seed=${seed} stage ${div.stage.number} spline clearance`
          ).toBeGreaterThanOrEqual(minSplineGap);

          // Strict clearance from every neighboring waypoint circle
          for (const node of layout.nodes) {
            const nodeR = Math.max(compact ? 25 : 28, node.diameter / 2);
            const dNode = pointRectDist(node.x, node.y, div.labelRect) - nodeR;
            expect(
              dNode,
              `width=${width} seed=${seed} stage ${div.stage.number} vs node ${node.step} circle`
            ).toBeGreaterThanOrEqual(minNodeGap);
          }
        }
      }
    }
  }, 30_000);

  it('spaces ridge lessons strictly farther by arc length than breather lessons across seeds', () => {
    for (const [width, compact] of [
      [920, false],
      [375, true]
    ] as const) {
      for (const seed of [0, 1, 2, 7, 15]) {
        const layout = getTrailLayout(width, compact, seed);

        for (let i = 1; i < layout.nodes.length; i++) {
          expect(layout.nodes[i].arcLength).toBeGreaterThan(layout.nodes[i - 1].arcLength);
          expect(layout.nodes[i].incomingArcLength).toBeCloseTo(
            layout.segments[i - 1].arcLength,
            2
          );
        }

        const breatherArcs = layout.nodes
          .slice(1)
          .filter((n) => n.tier === 'breather')
          .map((n) => n.incomingArcLength);
        const standardArcs = layout.nodes
          .slice(1)
          .filter((n) => n.tier === 'standard')
          .map((n) => n.incomingArcLength);
        const ridgeArcs = layout.nodes
          .slice(1)
          .filter((n) => n.tier === 'ridge')
          .map((n) => n.incomingArcLength);

        expect(breatherArcs.length).toBeGreaterThanOrEqual(5);
        expect(ridgeArcs.length).toBeGreaterThanOrEqual(10);
        expect(Math.max(...breatherArcs)).toBeLessThan(Math.min(...standardArcs));
        expect(Math.max(...standardArcs)).toBeLessThan(Math.min(...ridgeArcs));
      }
    }
  });

  it('guarantees collision-free cartographic labels (zero clipping, node overlap, label overlap, or spline slash) across multiple seeds and widths', () => {
    for (const [width, compact] of [
      [920, false],
      [720, false],
      [375, true],
      [343, true],
      [320, true],
      [288, true]
    ] as const) {
      for (let seed = 0; seed < 20; seed++) {
        const layout = getTrailLayout(width, compact, seed);

        for (const node of layout.nodes) {
          expect(
            node.labelRect.left,
            `w=${width} s=${seed} step ${node.step} left`
          ).toBeGreaterThanOrEqual(0);
          expect(
            node.labelRect.right,
            `w=${width} s=${seed} step ${node.step} right`
          ).toBeLessThanOrEqual(width);
          expect(
            node.labelRect.top,
            `w=${width} s=${seed} step ${node.step} top`
          ).toBeGreaterThanOrEqual(0);
          expect(
            node.labelRect.bottom,
            `w=${width} s=${seed} step ${node.step} bottom`
          ).toBeLessThanOrEqual(layout.totalHeight);

          for (const other of layout.nodes) {
            const d = pointRectDist(other.x, other.y, node.labelRect);
            const minClear =
              other.step === node.step ? Math.max(20, other.diameter / 2) : other.diameter / 2 + 2;
            expect(
              d,
              `w=${width} s=${seed} label ${node.step} (${node.labelAnchor}) vs node ${other.step}`
            ).toBeGreaterThanOrEqual(minClear - 1);
          }
        }

        const slashed: string[] = [];
        for (const node of layout.nodes) {
          const hitR = Math.max(compact ? 25 : 28, node.diameter / 2);
          const hit = layout.splineSamples.some(
            (pt) =>
              Math.hypot(pt.x - node.x, pt.y - node.y) >= hitR + 4 &&
              pointRectDist(pt.x, pt.y, node.labelRect) < 2
          );
          if (hit) slashed.push(`step ${node.step} (${node.labelAnchor})`);
        }
        expect(slashed, `w=${width} s=${seed} labels slashed by trail`).toEqual([]);

        const labelOverlaps: string[] = [];
        for (let i = 0; i < layout.nodes.length; i++) {
          for (let j = i + 1; j < layout.nodes.length; j++) {
            const a = layout.nodes[i].labelRect;
            const b = layout.nodes[j].labelRect;
            if (
              a.left < b.right + 2 &&
              a.right + 2 > b.left &&
              a.top < b.bottom + 2 &&
              a.bottom + 2 > b.top
            ) {
              labelOverlaps.push(`${layout.nodes[i].step}-${layout.nodes[j].step}`);
            }
          }
        }
        expect(labelOverlaps, `w=${width} s=${seed} overlapping label pairs`).toEqual([]);
      }
    }
  }, 30_000);
});
