import { LESSONS } from '../../training/sequence';
import { DEFAULT_MASTERY_POLICY, type CharacterMastery } from '../../training/v2/types';
import { KOCH_TERRAIN, type KochTerrainHint, type KochTerrainTier } from './koch-terrain';

export interface KochStage {
  number: number;
  startStep: number;
  endStep: number;
  cumulativeChars: number;
}

export const KOCH_STAGES: readonly KochStage[] = [
  { number: 1, startStep: 1, endStep: 5, cumulativeChars: 6 },
  { number: 2, startStep: 6, endStep: 11, cumulativeChars: 12 },
  { number: 3, startStep: 12, endStep: 17, cumulativeChars: 18 },
  { number: 4, startStep: 18, endStep: 23, cumulativeChars: 24 },
  { number: 5, startStep: 24, endStep: 29, cumulativeChars: 30 },
  { number: 6, startStep: 30, endStep: 34, cumulativeChars: 35 },
  { number: 7, startStep: 35, endStep: 39, cumulativeChars: 40 }
];

export type TrailLabelSide = 'left' | 'right';

export interface TrailNodeLayout {
  step: number;
  chars: string;
  stage: KochStage;
  tier: KochTerrainTier;
  elevation: number;
  climbScore: number;
  terrainHint?: KochTerrainHint;
  diameter: number;
  xPct: number;
  x: number;
  y: number;
  labelSide: TrailLabelSide;
  labelOffsetPx: number;
  labelMaxPx: number;
}

export interface TrailStageDivider {
  stage: KochStage;
  x: number;
  y: number;
  isFirst: boolean;
}

export interface TrailSegment {
  fromStep: number;
  toStep: number;
  d: string;
}

export interface TrailLayout {
  width: number;
  totalHeight: number;
  nodeSize: number;
  nodes: TrailNodeLayout[];
  dividers: TrailStageDivider[];
  segments: TrailSegment[];
}

export function isSmallPunctuation(chars: string): boolean {
  return chars === '.' || chars === ',';
}

export function isTallPunctuation(chars: string): boolean {
  return chars === '/' || chars === '?';
}

export function stageForStep(step: number): KochStage {
  return (
    KOCH_STAGES.find((stage) => step >= stage.startStep && step <= stage.endStep) ??
    KOCH_STAGES[KOCH_STAGES.length - 1]
  );
}

export function nodeDiameterForTier(tier: KochTerrainTier, compact: boolean): number {
  if (compact) {
    if (tier === 'breather') return 46;
    if (tier === 'ridge') return 54;
    return 52;
  }
  if (tier === 'breather') return 50;
  if (tier === 'ridge') return 60;
  return 58;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Evaluates a cubic Bézier point at parameter t in [0, 1]. */
function cubicAt(p0: number, c1: number, c2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p3;
}

/**
 * Generates deterministic, non-repetitive horizontal anchors (% of canvas width)
 * driven directly by Koch curriculum terrain signals (tier, climbScore, ditDahBalance).
 *
 * Produces varied cartographic movement across the full width:
 * - 2–3 node lateral traverses across open terrain,
 * - relaxed gentle straightaways through breather valleys,
 * - wider switchback curves when climbing to ridges or pivoting strongly in rhythm.
 */
function buildRouteXPcts(compact: boolean): number[] {
  const minX = compact ? 20 : 18;
  const maxX = compact ? 80 : 82;
  const xPcts: number[] = [];

  let x = compact ? 24 : 22;
  let dir = 1; // +1 = traversing right, -1 = traversing left
  let stepsInDir = 0;

  for (let idx = 0; idx < KOCH_TERRAIN.length; idx++) {
    const curr = KOCH_TERRAIN[idx];
    const prev = idx > 0 ? KOCH_TERRAIN[idx - 1] : null;

    if (idx === 0) {
      xPcts.push(x);
      continue;
    }

    const balanceDelta = prev ? curr.ditDahBalance - prev.ditDahBalance : 0;
    const strongRhythmPivot = Math.abs(balanceDelta) >= 1.15;

    if (curr.tier === 'breather') {
      // Valley breather: compact gentle drift or calm straightaway.
      const drift = 7 + curr.climbScore * 20;
      const roomAhead = dir > 0 ? maxX - x : x - minX;
      if (roomAhead < 14) {
        dir = -dir;
        stepsInDir = 0;
      }
      x = clamp(x + dir * drift, minX, maxX);
      stepsInDir++;
    } else if (curr.tier === 'ridge') {
      // Ridge climb: wider deliberate switchback or traverse across contour slopes.
      const roomAhead = dir > 0 ? maxX - x : x - minX;
      const shouldSwitchback =
        roomAhead < 22 ||
        (stepsInDir >= 2 && ((dir > 0 && x > 62) || (dir < 0 && x < 38))) ||
        (strongRhythmPivot && ((dir > 0 && x > 56) || (dir < 0 && x < 44)));

      if (shouldSwitchback) {
        dir = -dir;
        stepsInDir = 0;
      }

      const sweep = 21 + curr.climbScore * 14;
      x = clamp(x + dir * sweep, minX, maxX);
      stepsInDir++;
    } else {
      // Standard terrain: allow 2–3 node traverses before curving back,
      // with rhythm pivots steering natural meanders.
      const roomAhead = dir > 0 ? maxX - x : x - minX;
      const reachedFarSide = (dir > 0 && x >= maxX - 10) || (dir < 0 && x <= minX + 10);
      const rhythmTurn =
        strongRhythmPivot && stepsInDir >= 2 && ((dir > 0 && x > 54) || (dir < 0 && x < 46));

      if (reachedFarSide || roomAhead < 16 || rhythmTurn || stepsInDir >= 2) {
        dir = -dir;
        stepsInDir = 0;
      }

      // Modulate horizontal pace with dit/dah balance so consecutive standard steps
      // arc organically rather than falling on a collinear straight diagonal.
      const balanceArc = (curr.ditDahBalance * dir + 1) * 4;
      const pace = 14 + curr.climbScore * 15 + balanceArc + (stepsInDir === 0 ? 5 : 0);
      x = clamp(x + dir * pace, minX, maxX);
      stepsInDir++;
    }

    // Keep compact mobile waypoints gently clear of the dead-center 42%..58% band
    // so flipped left/right inline labels stay single-line and never clip at 320px.
    let finalX = x;
    if (compact && finalX > 42 && finalX < 58) {
      finalX = finalX < 50 ? 41 : 59;
    }
    xPcts.push(Math.round(finalX * 10) / 10);
  }

  return xPcts;
}

/**
 * Vertical stride into a waypoint driven by Koch climb effort:
 * compact valley glides for breathers, moderate pace for standard lessons,
 * stretched climbs for ridge passes.
 */
function verticalStepFor(
  currTier: KochTerrainTier,
  currClimb: number,
  prevTier: KochTerrainTier,
  compact: boolean
): number {
  if (currTier === 'breather') {
    return compact ? 72 : 80;
  }
  if (currTier === 'ridge') {
    const extra = Math.round(currClimb * (compact ? 14 : 18));
    return (compact ? 104 : 122) + extra;
  }
  const base = compact ? 82 : 94;
  const climbLift = Math.round(currClimb * (compact ? 18 : 22));
  // Stepping out of a breather valley eases back into standard cadence.
  const valleyEase = prevTier === 'breather' ? (compact ? -4 : -4) : 0;
  return base + climbLift + valleyEase;
}

/**
 * Computes exact waypoint coordinates, side-aware label geometry, trail-anchored
 * etched stage markers, and kink-free monotone-Y C1 cubic Bézier spline segments
 * connecting all 39 Koch lessons.
 */
export function buildTrailLayout(widthPx: number, compact: boolean): TrailLayout {
  const width = Math.max(240, Math.round(widthPx));
  const nodeSize = nodeDiameterForTier('standard', compact);
  const topDividerY = compact ? 18 : 20;
  const firstNodeY = compact ? 74 : 84;
  const stageGap = compact ? 64 : 76;
  const bottomPad = compact ? 70 : 84;

  const xPcts = buildRouteXPcts(compact);
  const nodes: TrailNodeLayout[] = [];
  const labelGap = compact ? 10 : 12;
  const edgePad = 4;

  let y = firstNodeY;
  for (let idx = 0; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const stage = stageForStep(step);
    const terrain = KOCH_TERRAIN[idx];
    const prevTerrain = idx > 0 ? KOCH_TERRAIN[idx - 1] : terrain;

    if (idx > 0) {
      const stride = verticalStepFor(terrain.tier, terrain.climbScore, prevTerrain.tier, compact);
      const dividerPad = step === stage.startStep ? stageGap : 0;
      y = nodes[idx - 1].y + stride + dividerPad;
    }

    const xPct = xPcts[idx] ?? 50;
    const x = (xPct / 100) * width;
    const diameter = nodeDiameterForTier(terrain.tier, compact);
    const ringPad = terrain.tier === 'ridge' ? 5 : 0;
    const outerRadius = diameter / 2 + ringPad;
    const labelSide: TrailLabelSide = xPct < 50 ? 'right' : 'left';
    const labelOffsetPx = ringPad + labelGap;
    const availableSpace =
      labelSide === 'right'
        ? width - (x + outerRadius + labelGap) - edgePad
        : x - outerRadius - labelGap - edgePad;
    const labelMaxPx = Math.max(76, Math.floor(availableSpace));

    nodes.push({
      step,
      chars: LESSONS[idx],
      stage,
      tier: terrain.tier,
      elevation: terrain.elevation,
      climbScore: terrain.climbScore,
      terrainHint: terrain.terrainHint,
      diameter,
      xPct,
      x,
      y,
      labelSide,
      labelOffsetPx,
      labelMaxPx
    });
  }

  // Compute monotone-Y C1-continuous slopes (dx/dy) using Fritsch–Carlson harmonic
  // averaging: zero overshoot, zero pinched S-kinks, vertical apexes at switchbacks,
  // and gentle sweeping arcs across multi-node traverses (no rigid 45° diagonals).
  const slopes = nodes.map((node, idx) => {
    const prev = nodes[idx - 1];
    const next = nodes[idx + 1];

    if (!prev && next) {
      const sOut = (next.x - node.x) / Math.max(1, next.y - node.y);
      return clamp(sOut * 0.35, -0.75, 0.75);
    }
    if (prev && !next) {
      const sIn = (node.x - prev.x) / Math.max(1, node.y - prev.y);
      return clamp(sIn * 0.35, -0.75, 0.75);
    }
    if (!prev || !next) return 0;

    const sIn = (node.x - prev.x) / Math.max(1, node.y - prev.y);
    const sOut = (next.x - node.x) / Math.max(1, next.y - node.y);

    // Local horizontal apex (switchback reversal): vertical tangent gives a lush,
    // rounded cartographic bend with zero kink.
    if (sIn * sOut <= 0) {
      return 0;
    }

    // Monotonic lateral traverse: damped harmonic mean curves fluidly through
    // intermediate waypoints while avoiding straight ruler diagonals.
    const harmonic = (2 * sIn * sOut) / (sIn + sOut);
    const collinearDamp = Math.abs(sIn - sOut) < 0.35 ? 0.36 : 0.56;
    return clamp(harmonic * collinearDamp, -0.85, 0.85);
  });

  const segments: TrailSegment[] = [];
  const firstDividerSafe = compact ? 92 : 112;
  const dividers: TrailStageDivider[] = [
    {
      stage: KOCH_STAGES[0],
      x: Math.max(
        firstDividerSafe,
        Math.min(width - firstDividerSafe, Math.round(nodes[0].x + (compact ? 40 : 56)))
      ),
      y: topDividerY,
      isFirst: true
    }
  ];

  const splineMargin = compact ? 18 : 26;

  for (let idx = 0; idx < nodes.length - 1; idx++) {
    const p1 = nodes[idx];
    const p2 = nodes[idx + 1];
    const dy = p2.y - p1.y;
    const dx = Math.abs(p2.x - p1.x);
    // Slightly deeper vertical tension on wide crossings keeps the spline
    // clear of horizontal inline labels beside each node.
    const tau = dx > width * 0.22 ? 0.46 : 0.42;

    const cp1x = clamp(p1.x + slopes[idx] * dy * tau, splineMargin, width - splineMargin);
    const cp1y = p1.y + dy * tau;
    const cp2x = clamp(p2.x - slopes[idx + 1] * dy * tau, splineMargin, width - splineMargin);
    const cp2y = p2.y - dy * tau;

    segments.push({
      fromStep: p1.step,
      toStep: p2.step,
      d: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    });

    if (p2.step === p2.stage.startStep && p2.stage.number > 1) {
      const midX = cubicAt(p1.x, cp1x, cp2x, p2.x, 0.5);
      const midY = cubicAt(p1.y, cp1y, cp2y, p2.y, 0.5);
      const safeMargin = compact ? 96 : 116;
      dividers.push({
        stage: p2.stage,
        x: Math.max(safeMargin, Math.min(width - safeMargin, Math.round(midX))),
        y: Math.round(midY),
        isFirst: false
      });
    }
  }

  const lastY = nodes[nodes.length - 1]?.y ?? firstNodeY;
  return {
    width,
    totalHeight: lastY + bottomPad,
    nodeSize,
    nodes,
    dividers,
    segments
  };
}

/**
 * Derives 0..1 unlock progress for the active frontier lesson from scored answers
 * and distinct guided sessions so the circular progress ring reflects live progress.
 */
export function deriveLessonUnlockProgress(
  step: number,
  masteryMap: ReadonlyMap<string, CharacterMastery>,
  remainingMasteries?: readonly CharacterMastery[],
  courseComplete = false
): number {
  if (courseComplete && step === LESSONS.length) return 1;
  const chars = (LESSONS[step - 1] ?? '').split('');
  if (chars.length === 0) return 0;

  const remainingByChar = new Map<string, CharacterMastery>();
  if (remainingMasteries) {
    for (const item of remainingMasteries) {
      remainingByChar.set(item.character, item);
    }
  }

  let total = 0;
  for (const ch of chars) {
    const mastery = remainingByChar.get(ch) ?? masteryMap.get(ch);
    if (!mastery) continue;
    const attemptsRatio = Math.min(
      1,
      mastery.totalAttempts / DEFAULT_MASTERY_POLICY.minAttemptsForStability
    );
    const sessionsRatio = Math.min(
      1,
      mastery.sessionCount / DEFAULT_MASTERY_POLICY.minSessionsForStability
    );
    total += attemptsRatio * 0.7 + sessionsRatio * 0.3;
  }
  return Math.max(0, Math.min(1, total / chars.length));
}

/** True when at least one new character introduced by `step` has scored attempts. */
export function lessonHasPartialProgress(
  step: number,
  masteryMap: ReadonlyMap<string, CharacterMastery>,
  remainingMasteries?: readonly CharacterMastery[]
): boolean {
  const chars = (LESSONS[step - 1] ?? '').split('');
  const remainingByChar = new Map<string, CharacterMastery>();
  if (remainingMasteries) {
    for (const item of remainingMasteries) {
      remainingByChar.set(item.character, item);
    }
  }
  return chars.some((ch) => {
    const mastery = remainingByChar.get(ch) ?? masteryMap.get(ch);
    return (mastery?.totalAttempts ?? 0) > 0;
  });
}
