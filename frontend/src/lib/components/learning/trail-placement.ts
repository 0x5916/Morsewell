/**
 * Cartographic placement and spline terrain feature extraction for the Learn trail map.
 *
 * Places collision-free 6-anchor lesson labels, anchors Stage 1–7 markers clear of
 * the route spline and lesson labels, and extracts unoccupied hill crests, valley
 * saddles, and switchback spurs for Marching Squares contour coupling.
 */

import type {
  KochStage,
  LabelRect,
  SplineSample,
  SplineTerrainFeature,
  TrailLabelAnchor,
  TrailLabelSide,
  TrailNodeLayout,
  TrailPhysics,
  TrailStageDivider
} from './trail-geometry';

export interface StageMidpointHint {
  stage: KochStage;
  prevIdx: number;
  nextIdx: number;
  midS: number;
  midPt: SplineSample;
}

export interface LabelPlacementResult {
  anchor: TrailLabelAnchor;
  side: TrailLabelSide;
  dxPx: number;
  dyPx: number;
  maxPx: number;
  rect: LabelRect;
}

const LABEL_ANCHORS: readonly TrailLabelAnchor[] = [
  'right',
  'left',
  'top-right',
  'bottom-right',
  'top-left',
  'bottom-left'
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Reserves clearance for the expanded active/selected disc (50px compact / 56px desktop),
 * which always exceeds every inactive tier disc radius (<= 19px).
 */
function activeNodeRadius(compact: boolean): number {
  return compact ? 25 : 28;
}

function shortfallPenalty(shortfall: number, base: number, slope: number): number {
  return shortfall > 0 ? base + shortfall * slope : 0;
}

function rectsOverlap(a: LabelRect, b: LabelRect, pad = 0): boolean {
  return (
    a.left < b.right + pad &&
    a.right + pad > b.left &&
    a.top < b.bottom + pad &&
    a.bottom + pad > b.top
  );
}

function rectGap(a: LabelRect, b: LabelRect): number {
  const dx = Math.max(0, a.left - b.right, b.left - a.right);
  const dy = Math.max(0, a.top - b.bottom, b.top - a.bottom);
  return Math.hypot(dx, dy);
}

function pointRectDist(px: number, py: number, rect: LabelRect): number {
  const dx = px < rect.left ? rect.left - px : px > rect.right ? px - rect.right : 0;
  const dy = py < rect.top ? rect.top - py : py > rect.bottom ? py - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

/**
 * Extracts unoccupied hill crests, valley basins, and outer switchback spurs
 * from the finished G2 route spline so Marching Squares contours wrap naturally
 * around every generated route's real bends and sweeps.
 */
export function extractSplineTerrainFeatures(
  lut: readonly SplineSample[],
  nodeSamples: readonly SplineSample[],
  physics: TrailPhysics
): SplineTerrainFeature[] {
  const features: SplineTerrainFeature[] = [];
  const nearNode = (x: number, y: number, radius: number) =>
    nodeSamples.some((n) => Math.hypot(n.x - x, n.y - y) < radius);
  const nearFeature = (x: number, y: number, radius: number) =>
    features.some((f) => Math.hypot(f.x - x, f.y - y) < radius);

  const stride = 8;
  for (let i = stride; i < lut.length - stride; i += 2) {
    const prev = lut[i - stride];
    const curr = lut[i];
    const next = lut[i + stride];

    const dyIn = curr.y - prev.y;
    const dyOut = next.y - curr.y;
    const absK = Math.abs(curr.kappa);

    // Unoccupied hill crest: trail arched upward (dyIn < -1.2) then crests downward
    if (
      dyIn < -1.2 &&
      dyOut > 1.2 &&
      !nearNode(curr.x, curr.y, 24) &&
      !nearFeature(curr.x, curr.y, 70)
    ) {
      features.push({ x: curr.x, y: curr.y + 18, kind: 'crest', strength: 0.95 });
      continue;
    }

    // Unoccupied outer curvature peak (sweeping switchback spur)
    const isLocalCurvaturePeak =
      absK >= physics.kappaMax * 0.45 &&
      absK >= Math.abs(lut[i - 2].kappa) &&
      absK >= Math.abs(lut[i + 2].kappa);

    if (isLocalCurvaturePeak && !nearNode(curr.x, curr.y, 26) && !nearFeature(curr.x, curr.y, 85)) {
      const turnSign = Math.sign(curr.kappa) || 1;
      features.push({
        x: curr.x + curr.nx * turnSign * 26,
        y: curr.y + curr.ny * turnSign * 14,
        kind: 'switchback',
        strength: clamp(0.65 + (absK / physics.kappaMax) * 0.3, 0.65, 0.95)
      });
      continue;
    }

    // Serene valley saddle around inflection points (near-zero curvature open glide)
    if (
      absK < physics.kappaMax * 0.08 &&
      lut[i - 3].kappa * lut[i + 3].kappa < 0 &&
      !nearNode(curr.x, curr.y, 28) &&
      !nearFeature(curr.x, curr.y, 110)
    ) {
      features.push({ x: curr.x, y: curr.y, kind: 'valley', strength: 0.72 });
    }
  }

  return features;
}

/**
 * Chooses the cleanest of 6 cartographic label anchors using deterministic
 * bounding-box collision checks against viewport edges, neighboring waypoint
 * circles, placed labels, stage pockets, and the sampled trail polyline.
 */
function chooseCollisionFreeLabel(
  nodeIdx: number,
  nodeSamples: readonly SplineSample[],
  polyline: readonly SplineSample[],
  placedLabels: readonly LabelRect[],
  stageMidpoints: readonly StageMidpointHint[],
  width: number,
  totalHeight: number,
  compact: boolean
): LabelPlacementResult {
  const sample = nodeSamples[nodeIdx];
  const { x, y } = sample;
  const hitR = activeNodeRadius(compact);
  const gapH = compact ? 9 : 12;
  const gapV = compact ? 6 : 7;
  const edgePad = compact ? 6 : 12;

  // Conservative text-box estimate covering "Lesson 12 · Current" / "Next unlock" / "Mastered"
  const estW = compact ? 96 : 128;
  const estH = compact ? 32 : 36;
  const minComfortW = compact ? 114 : 132;
  const firstTopLimit = compact ? 48 : 60;
  const pocketR = compact ? 34 : 38;

  // Outward bend normal from analytical signed curvature
  const turnSign = Math.abs(sample.kappa) > 1e-4 ? Math.sign(sample.kappa) : 0;
  const outUx = turnSign !== 0 ? -sample.nx * turnSign : x < width * 0.5 ? 1 : -1;
  const outUy = turnSign !== 0 ? -sample.ny * turnSign : 0;
  const openSideRight = x < width * 0.5;

  let best: LabelPlacementResult | null = null;
  let bestScore = Infinity;

  for (const anchor of LABEL_ANCHORS) {
    const isRight = anchor.endsWith('right');
    const side: TrailLabelSide = isRight ? 'right' : 'left';
    const isHorizontal = anchor === 'right' || anchor === 'left';
    const isTop = anchor.startsWith('top');

    const baseDx = isHorizontal ? hitR + gapH : compact ? 0 : 4;
    const baseDy = isHorizontal ? 0 : hitR + gapV;
    const offsetVariants: Array<[number, number, number]> = isHorizontal
      ? [
          [baseDx, 0, 0],
          [baseDx + 10, 0, 18]
        ]
      : [
          [baseDx, baseDy, 0],
          [baseDx, baseDy + 8, 16],
          [baseDx + 12, baseDy + 4, 22],
          [baseDx, baseDy + 22, 40]
        ];

    for (const [dxPx, dyPx, variantPenalty] of offsetVariants) {
      const availW = isRight ? width - (x + dxPx) - edgePad : x - dxPx - edgePad;
      const boxW = Math.min(estW, Math.max(64, availW));

      const left = isRight ? x + dxPx : x - dxPx - boxW;
      const right = isRight ? x + dxPx + boxW : x - dxPx;
      const top = isHorizontal ? y - estH / 2 : isTop ? y - dyPx - estH : y + dyPx;
      const bottom = isHorizontal ? y + estH / 2 : isTop ? y - dyPx : y + dyPx + estH;
      const rect: LabelRect = { left, right, top, bottom };
      const midY = (top + bottom) * 0.5;

      let score = variantPenalty;

      // 1. Canvas edge clipping & narrow-wrap penalty
      score += shortfallPenalty(edgePad - left, 80000, 200);
      score += shortfallPenalty(right - (width - edgePad), 80000, 200);
      score += shortfallPenalty(46 - top, 12000, 100);
      score += shortfallPenalty(bottom - (totalHeight - 14), 12000, 100);
      score += shortfallPenalty(estW - availW, 0, 18);
      if (availW < minComfortW) score += 1400;
      if (availW < 78) score += 18000;

      // 2. Trail polyline slash check
      let minSplineDist = Infinity;
      for (let k = 0; k < polyline.length; k++) {
        const pt = polyline[k];
        if (Math.hypot(pt.x - x, pt.y - y) < hitR + 3) continue;
        if (pt.y < top - 20 || pt.y > bottom + 20) continue;
        const d = pointRectDist(pt.x, pt.y, rect);
        if (d < minSplineDist) minSplineDist = d;
        if (d < 4) score += 62000;
        else if (d < 12) score += (12 - d) * 125;
      }
      score += shortfallPenalty(16 - minSplineDist, 0, 14);

      // 3. Neighboring waypoint circle collision check
      for (let j = 0; j < nodeSamples.length; j++) {
        if (j === nodeIdx) continue;
        const other = nodeSamples[j];
        if (Math.abs(other.y - midY) > estH + hitR + 18) continue;
        const d = pointRectDist(other.x, other.y, rect);
        if (d < hitR + 8) score += 65000 + (hitR + 8 - d) * 140;
        else if (d < hitR + 16) score += (hitR + 16 - d) * 24;
      }

      // 4. Placed label collision check
      for (let j = 0; j < placedLabels.length; j++) {
        if (j === nodeIdx) continue;
        const otherRect = placedLabels[j];
        if (rectsOverlap(rect, otherRect, 2)) score += 60000;
        else if (rectsOverlap(rect, otherRect, 14)) score += 5200;
        else if (rectsOverlap(rect, otherRect, 24)) score += 440;
      }

      // 4b. Leave breathing room around Stage 1 header & Stage 2..7 transition pockets
      if (nodeIdx === 0) {
        score += shortfallPenalty(firstTopLimit - top, 2200, 80);
      }
      for (const hint of stageMidpoints) {
        const isAdjacentToStage = hint.prevIdx === nodeIdx || hint.nextIdx === nodeIdx;
        if (!isAdjacentToStage && Math.abs(hint.midPt.y - midY) > 80) continue;
        const dMid = pointRectDist(hint.midPt.x, hint.midPt.y, rect);
        if (dMid < pocketR) {
          score +=
            (isAdjacentToStage ? 3000 : 1200) + (pocketR - dMid) * (isAdjacentToStage ? 105 : 45);
        }
        if (isAdjacentToStage && !isHorizontal) {
          const prevY = nodeSamples[hint.prevIdx].y;
          const nextY = nodeSamples[hint.nextIdx].y;
          if (hint.prevIdx === nodeIdx && !isTop) {
            score += 70000;
          } else if (hint.nextIdx === nodeIdx && isTop) {
            score += 70000;
          } else if (midY > Math.min(prevY, nextY) + 2 && midY < Math.max(prevY, nextY) - 2) {
            score += 4800;
          }
        }
      }

      // 5. Cartographic aesthetic tie-breakers
      const cx = (left + right) * 0.5 - x;
      const cy = midY - y;
      const cLen = Math.hypot(cx, cy) || 1;
      const dirX = cx / cLen;
      const dirY = cy / cLen;

      score -= Math.abs(dirX * sample.nx + dirY * sample.ny) * 24;
      score -= (dirX * outUx + dirY * outUy) * 14;
      if (isRight === openSideRight) score -= 10;
      if (isHorizontal && Math.abs(sample.ty) > 0.62) score -= 12;

      if (score < bestScore) {
        bestScore = score;
        best = {
          anchor,
          side,
          dxPx: Math.round(dxPx),
          dyPx: Math.round(dyPx),
          maxPx: Math.max(68, Math.floor(availW)),
          rect
        };
      }
    }
  }

  return best!;
}

/** Places all 39 lesson labels with 3-pass mutual relaxation to eliminate overlaps. */
export function placeNodeLabels(
  nodeSamples: readonly SplineSample[],
  polyline: readonly SplineSample[],
  stageMidpoints: readonly StageMidpointHint[],
  width: number,
  totalHeight: number,
  compact: boolean
): LabelPlacementResult[] {
  const results: LabelPlacementResult[] = [];
  const placedLabels: LabelRect[] = [];

  for (let idx = 0; idx < nodeSamples.length; idx++) {
    const label = chooseCollisionFreeLabel(
      idx,
      nodeSamples,
      polyline,
      placedLabels,
      stageMidpoints,
      width,
      totalHeight,
      compact
    );
    results.push(label);
    placedLabels.push(label.rect);
  }

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (let idx = 0; idx < nodeSamples.length; idx++) {
      const refined = chooseCollisionFreeLabel(
        idx,
        nodeSamples,
        polyline,
        placedLabels,
        stageMidpoints,
        width,
        totalHeight,
        compact
      );
      if (
        refined.anchor !== results[idx].anchor ||
        refined.dxPx !== results[idx].dxPx ||
        refined.dyPx !== results[idx].dyPx
      ) {
        results[idx] = refined;
        placedLabels[idx] = refined.rect;
        changed = true;
      }
    }
    if (!changed) break;
  }

  return results;
}

interface DividerCandidate {
  cx: number;
  cy: number;
  baseCost: number;
}

function makeDividerRect(cx: number, cy: number, halfW: number, halfH: number): LabelRect {
  return { left: cx - halfW, right: cx + halfW, top: cy - halfH, bottom: cy + halfH };
}

function placeFirstStageDivider(
  firstStage: KochStage,
  nodes: readonly TrailNodeLayout[],
  width: number,
  compact: boolean,
  estHalfW: number,
  estHalfH: number,
  safeMargin: number
): TrailStageDivider {
  const firstNode = nodes[0];
  const hitR = activeNodeRadius(compact);
  const clampedFirstX = clamp(firstNode.x, safeMargin, width - safeMargin);
  let firstX = Math.round(clampedFirstX);
  const firstY = compact ? 22 : 34;
  let bestScore = Infinity;

  for (const candX of [
    firstNode.x,
    width * 0.5,
    safeMargin,
    width - safeMargin,
    firstNode.x - 60,
    firstNode.x + 60
  ]) {
    const cx = Math.round(clamp(candX, safeMargin, width - safeMargin));
    const rect = makeDividerRect(cx, firstY, estHalfW, estHalfH);
    let score = Math.abs(cx - clampedFirstX) * 0.5;
    for (let i = 0; i < Math.min(4, nodes.length); i++) {
      const gap = rectGap(rect, nodes[i].labelRect);
      if (gap <= 0) score += 60000;
      else if (gap < 12) score += 16000 + (12 - gap) * 1000;
      score += shortfallPenalty(hitR + 12 - pointRectDist(nodes[i].x, nodes[i].y, rect), 8000, 120);
    }
    if (score < bestScore) {
      bestScore = score;
      firstX = cx;
    }
  }

  return {
    stage: firstStage,
    x: firstX,
    y: firstY,
    arcLength: 0,
    anchorX: firstNode.x,
    anchorY: firstNode.y,
    labelRect: makeDividerRect(firstX, firstY, estHalfW, estHalfH),
    isFirst: true
  };
}

function collectStageDividerCandidates(
  prevNode: TrailNodeLayout,
  spanS: number,
  midPt: SplineSample,
  minPairY: number,
  maxPairY: number,
  verticalSpan: number,
  idealY: number,
  width: number,
  totalHeight: number,
  compact: boolean,
  safeMargin: number,
  sampleAtLength: (s: number) => SplineSample
): DividerCandidate[] {
  const candidates: DividerCandidate[] = [];

  // 1) Normal off-curve pockets anchored around the exact midpoint
  for (const frac of [0.5, 0.42, 0.58, 0.35, 0.65]) {
    const pt = frac === 0.5 ? midPt : sampleAtLength(prevNode.arcLength + spanS * frac);
    const fracPenalty = Math.abs(frac - 0.5) * 120;
    for (const distOff of [28, 40, 54, 70, 88, 108]) {
      for (const sign of [1, -1]) {
        candidates.push({
          cx: clamp(pt.x + pt.nx * sign * distOff, safeMargin, width - safeMargin),
          cy: pt.y + pt.ny * sign * distOff,
          baseCost: distOff * 0.3 + fracPenalty
        });
      }
    }
  }

  // 2) Dense 2D corridor sweep across the strictly ordered vertical band
  const bandYLo = Math.max(52, verticalSpan >= 36 ? minPairY + 4 : midPt.y - 36);
  const bandYHi = Math.min(totalHeight - 24, verticalSpan >= 36 ? maxPairY - 4 : midPt.y + 36);
  const xSpan = Math.max(0, width - 2 * safeMargin);
  const xStep = compact ? 8 : 16;

  const xs: number[] = [];
  if (xSpan <= 0) {
    xs.push(width * 0.5);
  } else {
    for (let cx = safeMargin; cx <= width - safeMargin + 0.5; cx += xStep) {
      xs.push(clamp(cx, safeMargin, width - safeMargin));
    }
    if (xs[xs.length - 1] < width - safeMargin - 0.5) {
      xs.push(width - safeMargin);
    }
  }

  for (let cy = bandYLo; cy <= bandYHi + 0.5; cy += 3) {
    const clampedY = clamp(cy, bandYLo, bandYHi);
    const yCost = Math.abs(clampedY - idealY) * 1.1;
    for (const cx of xs) {
      candidates.push({
        cx,
        cy: clampedY,
        baseCost: Math.abs(cx - midPt.x) * 0.25 + yCost + 4
      });
    }
  }

  return candidates;
}

function nearestArcLengthOnTrail(
  collisionPolyline: readonly SplineSample[],
  cx: number,
  cy: number,
  minS: number,
  maxS: number
): number {
  let bestS = (minS + maxS) * 0.5;
  let bestD2 = Infinity;
  for (let i = 0; i < collisionPolyline.length; i++) {
    const sp = collisionPolyline[i];
    if (sp.s < minS - 320 || sp.s > maxS + 320) continue;
    const dx = sp.x - cx;
    const dy = sp.y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = sp.s;
    }
  }
  return bestS;
}

/**
 * Anchors Stage 2..7 boundary markers strictly at the exact arc-length midpoint
 * between the last lesson of Stage k and the first lesson of Stage k+1, offset
 * cleanly off the trail curve into open space.
 */
export function placeStageDividers(
  nodes: readonly TrailNodeLayout[],
  collisionPolyline: readonly SplineSample[],
  stageMidpoints: readonly StageMidpointHint[],
  firstStage: KochStage,
  width: number,
  totalHeight: number,
  compact: boolean,
  sampleAtLength: (s: number) => SplineSample
): TrailStageDivider[] {
  const estHalfW = compact ? Math.min(76, Math.floor(width * 0.24)) : 94;
  const safeMargin = compact ? estHalfW + 6 : 104;
  const estHalfH = compact ? 13 : 15;
  const minSplineClear = compact ? 9 : 12;
  const hitR = activeNodeRadius(compact);

  const dividers: TrailStageDivider[] = [
    placeFirstStageDivider(firstStage, nodes, width, compact, estHalfW, estHalfH, safeMargin)
  ];

  for (const hint of stageMidpoints) {
    const prevNode = nodes[hint.prevIdx];
    const nextNode = nodes[hint.nextIdx];
    const spanS = nextNode.arcLength - prevNode.arcLength;
    const { midS, midPt } = hint;

    const minPairY = Math.min(prevNode.y, nextNode.y);
    const maxPairY = Math.max(prevNode.y, nextNode.y);
    const verticalSpan = maxPairY - minPairY;
    const prevLabelMidY = (prevNode.labelRect.top + prevNode.labelRect.bottom) * 0.5;
    const nextLabelMidY = (nextNode.labelRect.top + nextNode.labelRect.bottom) * 0.5;
    const verticalPad = verticalSpan >= 72 ? 20 : verticalSpan >= 52 ? 12 : 4;
    const orderFloorY = Math.max(minPairY + verticalPad, prevLabelMidY + verticalPad);
    const orderCeilY = Math.min(maxPairY - verticalPad, nextLabelMidY - verticalPad);
    const idealY =
      orderFloorY <= orderCeilY
        ? clamp(midPt.y, orderFloorY, orderCeilY)
        : (minPairY + maxPairY) * 0.5;

    const candidates = collectStageDividerCandidates(
      prevNode,
      spanS,
      midPt,
      minPairY,
      maxPairY,
      verticalSpan,
      idealY,
      width,
      totalHeight,
      compact,
      safeMargin,
      sampleAtLength
    );

    let bestX = Math.round(clamp(midPt.x, safeMargin, width - safeMargin));
    let bestY = Math.round(idealY);
    let bestScore = Infinity;

    for (const cand of candidates) {
      const cx = cand.cx;
      const cy = clamp(cand.cy, 52, totalHeight - 24);
      const rect = makeDividerRect(cx, cy, estHalfW, estHalfH);
      let score = cand.baseCost;

      // Prefer staying visually tethered near the transition arc
      const nearestS = nearestArcLengthOnTrail(
        collisionPolyline,
        cx,
        cy,
        prevNode.arcLength,
        nextNode.arcLength
      );
      if (nearestS <= prevNode.arcLength + 4 || nearestS >= nextNode.arcLength - 4) {
        score += 1800;
      } else {
        score += (Math.abs(nearestS - midS) / Math.max(1, spanS * 0.5)) * 70;
      }

      // Hard guard 1: Strict vertical ordering between Stage k and Stage k+1
      if (verticalSpan >= 36) {
        score += shortfallPenalty(minPairY + 6 - cy, 300000, 1400);
        score += shortfallPenalty(cy - (maxPairY - 6), 300000, 1400);
        score += shortfallPenalty(prevLabelMidY + 6 - cy, 280000, 1200);
        score += shortfallPenalty(cy - (nextLabelMidY - 6), 280000, 1200);
        score += shortfallPenalty(minPairY + verticalPad - cy, 60000, 600);
        score += shortfallPenalty(cy - (maxPairY - verticalPad), 60000, 600);
        score += shortfallPenalty(prevLabelMidY + verticalPad - cy, 55000, 500);
        score += shortfallPenalty(cy - (nextLabelMidY - verticalPad), 55000, 500);
        score += shortfallPenalty(prevNode.labelRect.bottom + 2 - rect.top, 2400, 110);
        score += shortfallPenalty(rect.bottom - (nextNode.labelRect.top - 2), 2400, 110);
      }

      // Hard guard 2: Keep trail spline strictly clear of the stage label pill
      let minSpDist = Infinity;
      for (let k = 0; k < collisionPolyline.length; k++) {
        const sp = collisionPolyline[k];
        if (Math.abs(sp.y - cy) > estHalfH + 26) continue;
        const dSp = pointRectDist(sp.x, sp.y, rect);
        if (dSp < minSpDist) minSpDist = dSp;
      }
      if (minSpDist < minSplineClear) {
        score += 240000 + (minSplineClear - minSpDist) * 4500;
      } else if (minSpDist < minSplineClear + 8) {
        score += (minSplineClear + 8 - minSpDist) * 280;
      }

      // Hard guard 3: Avoid all 39 node circles AND placed lesson labels
      for (const n of nodes) {
        if (Math.abs(n.y - cy) > 150) continue;
        const dNode = pointRectDist(n.x, n.y, rect);
        if (dNode < hitR + 8) score += 220000 + (hitR + 8 - dNode) * 2400;
        else if (dNode < hitR + 16) score += (hitR + 16 - dNode) * 160;

        const labelGap = rectGap(rect, n.labelRect);
        if (labelGap <= 0) score += 260000;
        else if (labelGap < 8) score += 110000 + (8 - labelGap) * 3200;
        else if (labelGap < 16) score += (16 - labelGap) * 200;
      }

      // Avoid overlapping previously placed stage dividers
      for (const prevDiv of dividers) {
        const divGap = rectGap(rect, prevDiv.labelRect);
        if (divGap <= 0) score += 140000;
        else if (divGap < 12) score += 20000 + (12 - divGap) * 600;
      }

      if (score < bestScore) {
        bestScore = score;
        bestX = Math.round(cx);
        bestY = Math.round(cy);
      }
    }

    dividers.push({
      stage: hint.stage,
      x: bestX,
      y: bestY,
      arcLength: midS,
      anchorX: midPt.x,
      anchorY: midPt.y,
      labelRect: makeDividerRect(bestX, bestY, estHalfW, estHalfH),
      isFirst: false
    });
  }

  return dividers;
}
