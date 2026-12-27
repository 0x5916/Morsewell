import { describe, expect, it } from 'vitest';
import {
  buildTrailLayout,
  hasPolylineSelfIntersection,
  type LabelRect,
  type Point2D
} from './trail-geometry';

function pointRectDist(px: number, py: number, rect: LabelRect): number {
  const dx = px < rect.left ? rect.left - px : px > rect.right ? px - rect.right : 0;
  const dy = py < rect.top ? rect.top - py : py > rect.bottom ? py - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

describe('trail-geometry (free-flowing trail first -> arc-length waypoints)', () => {
  it('generates a decoupled ~120-160 anchor C1 spline with zero self-intersections across desktop and mobile widths', () => {
    for (const [width, compact] of [
      [920, false],
      [720, false],
      [375, true],
      [320, true]
    ] as const) {
      const layout = buildTrailLayout(width, compact);

      expect(layout.anchorCount).toBeGreaterThanOrEqual(120);
      expect(layout.anchorCount).toBeLessThanOrEqual(170);
      expect(layout.nodes).toHaveLength(39);
      expect(layout.segments).toHaveLength(38);
      expect(layout.dividers).toHaveLength(7);

      // Zero self-intersections along the dense sampled route
      expect(hasPolylineSelfIntersection(layout.splineSamples)).toBe(false);

      // Full canvas width utilization (14%..86% desktop, 16%..84% mobile)
      const splineXPcts = layout.splineSamples.map((p) => (p.x / width) * 100);
      const minSplineX = Math.min(...splineXPcts);
      const maxSplineX = Math.max(...splineXPcts);
      if (compact) {
        expect(minSplineX).toBeGreaterThanOrEqual(13.5);
        expect(maxSplineX).toBeLessThanOrEqual(86.5);
        expect(minSplineX).toBeLessThanOrEqual(20);
        expect(maxSplineX).toBeGreaterThanOrEqual(80);
      } else {
        expect(minSplineX).toBeGreaterThanOrEqual(11.5);
        expect(maxSplineX).toBeLessThanOrEqual(88.5);
        expect(minSplineX).toBeLessThanOrEqual(18);
        expect(maxSplineX).toBeGreaterThanOrEqual(82);
      }
    }
  });

  it('contains genuine non-monotonic Y bends (unoccupied hill crests and valleys) rather than alternating ping-pong corners', () => {
    for (const [width, compact] of [
      [920, false],
      [375, true]
    ] as const) {
      const layout = buildTrailLayout(width, compact);

      // Count genuine upward climbs (segments where the curve rises meaningfully above
      // a preceding valley dip, i.e. local dy < 0 climbs)
      let upwardClimbCount = 0;
      let inClimb = false;
      let climbStartY = 0;
      for (let i = 1; i < layout.splineSamples.length; i++) {
        const dy = layout.splineSamples[i].y - layout.splineSamples[i - 1].y;
        if (dy < -0.5) {
          if (!inClimb) {
            inClimb = true;
            climbStartY = layout.splineSamples[i - 1].y;
          }
        } else if (inClimb) {
          if (climbStartY - layout.splineSamples[i - 1].y >= (compact ? 18 : 26)) {
            upwardClimbCount++;
          }
          inClimb = false;
        }
      }
      expect(upwardClimbCount).toBeGreaterThanOrEqual(8);

      // Multiple unoccupied hill crests and switchbacks exist between lessons
      const crests = layout.terrainFeatures.filter((f) => f.kind === 'crest');
      const valleys = layout.terrainFeatures.filter((f) => f.kind === 'valley');
      const switchbacks = layout.terrainFeatures.filter((f) => f.kind === 'switchback');
      expect(crests.length).toBeGreaterThanOrEqual(6);
      expect(valleys.length).toBeGreaterThanOrEqual(6);
      expect(switchbacks.length).toBeGreaterThanOrEqual(6);

      // Verify waypoints do NOT alternate left-right corners on every step:
      // many consecutive pairs stay on the same half or glide mid-traverse
      let sameHalfRuns = 0;
      let midTraverseNodes = 0;
      for (let i = 1; i < layout.nodes.length; i++) {
        const prevRight = layout.nodes[i - 1].xPct >= 50;
        const currRight = layout.nodes[i].xPct >= 50;
        if (prevRight === currRight) sameHalfRuns++;
      }
      for (const node of layout.nodes) {
        if (node.xPct >= 34 && node.xPct <= 66) midTraverseNodes++;
      }
      expect(sameHalfRuns).toBeGreaterThanOrEqual(12);
      expect(midTraverseNodes).toBeGreaterThanOrEqual(10);
    }
  });

  it('spaces ridge lessons strictly farther by arc length than breather lessons', () => {
    for (const [width, compact] of [
      [920, false],
      [375, true]
    ] as const) {
      const layout = buildTrailLayout(width, compact);

      // Arc lengths are strictly increasing and match segment lengths
      for (let i = 1; i < layout.nodes.length; i++) {
        expect(layout.nodes[i].arcLength).toBeGreaterThan(layout.nodes[i - 1].arcLength);
        expect(layout.nodes[i].incomingArcLength).toBeCloseTo(layout.segments[i - 1].arcLength, 2);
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
  });

  it('enforces safe minimum Euclidean clearance between all 39 nodes and zero label-edge or label-node collisions', () => {
    for (const [width, compact, minDist] of [
      [920, false, 84],
      [720, false, 80],
      [375, true, 68],
      [320, true, 64]
    ] as const) {
      const layout = buildTrailLayout(width, compact);

      let minPairDist = Infinity;
      let closestPair: [number, number] = [0, 0];
      for (let i = 0; i < layout.nodes.length; i++) {
        for (let j = i + 1; j < layout.nodes.length; j++) {
          const a: Point2D = layout.nodes[i];
          const b: Point2D = layout.nodes[j];
          const d = Math.hypot(b.x - a.x, b.y - a.y);
          if (d < minPairDist) {
            minPairDist = d;
            closestPair = [layout.nodes[i].step, layout.nodes[j].step];
          }
        }
      }
      expect(
        minPairDist,
        `width=${width} closest pair steps ${closestPair[0]}-${closestPair[1]}`
      ).toBeGreaterThanOrEqual(minDist);

      // Every label rect stays inside canvas bounds and clear of every waypoint disc
      for (const node of layout.nodes) {
        expect(node.labelRect.left, `step ${node.step} left`).toBeGreaterThanOrEqual(0);
        expect(node.labelRect.right, `step ${node.step} right`).toBeLessThanOrEqual(width);
        expect(node.labelRect.top, `step ${node.step} top`).toBeGreaterThanOrEqual(0);
        expect(node.labelRect.bottom, `step ${node.step} bottom`).toBeLessThanOrEqual(
          layout.totalHeight
        );

        for (const other of layout.nodes) {
          const d = pointRectDist(other.x, other.y, node.labelRect);
          const minClear =
            other.step === node.step ? Math.max(20, other.diameter / 2) : other.diameter / 2 + 2;
          expect(
            d,
            `width=${width} label ${node.step} (${node.labelAnchor}) vs node ${other.step}`
          ).toBeGreaterThanOrEqual(minClear - 1);
        }
      }

      // Uses multiple cartographic anchors (not just naive horizontal left/right)
      const distinctAnchors = new Set(layout.nodes.map((n) => n.labelAnchor));
      expect(distinctAnchors.size).toBeGreaterThanOrEqual(4);

      // Verify zero labels are slashed through their text interior by the trail polyline
      const slashed: string[] = [];
      for (const node of layout.nodes) {
        const hitR = Math.max(22, node.diameter / 2);
        const hit = layout.splineSamples.some(
          (pt) =>
            Math.hypot(pt.x - node.x, pt.y - node.y) >= hitR + 4 &&
            pointRectDist(pt.x, pt.y, node.labelRect) < 2
        );
        if (hit) slashed.push(`step ${node.step} (${node.labelAnchor})`);
      }
      expect(slashed, `width=${width} labels slashed by trail`).toEqual([]);

      // Verify zero label-to-label overlaps across all 39 lessons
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
      expect(labelOverlaps, `width=${width} overlapping label pairs`).toEqual([]);
    }
  });
});
