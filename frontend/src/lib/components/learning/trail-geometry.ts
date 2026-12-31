/**
 * Deterministic, zero-dependency, SSR-safe curvature-space (G2-smooth)
 * "Comfort Curve" topographic trail engine for the Learn map.
 *
 * Architecture:
 * 1. Integrate forward in uniform arc-length steps (`ds = 6px`) tracking
 *    `(x, y, headingPhi, curvatureKappa)` where `phi = 0` points straight down.
 * 2. Drive `phiTarget(s)` from a sum of incommensurate seeded river-meander
 *    sine harmonics modulated by Koch curriculum difficulty (`koch-terrain.ts`)
 *    and predictive soft viewport-margin restoring walls (`tanh`).
 * 3. Steer with damped curvature updates and bounded jerk (`|dKappa/ds| <= jerkMax`)
 *    plus strict minimum bend radius (`R_min >= 90px` desktop, `>= 62px` mobile)
 *    and bounded heading (`phiMax`), mathematically preventing sharp kinks or
 *    pinched hairpins.
 * 4. Run a fast mathematical comfort filter (rejection sampling over candidate
 *    sub-seeds) enforcing hard self-intersection, loop-to-loop clearance, and
 *    39-node spacing constraints while maximizing smoothness, bend variety, and
 *    balanced left-to-right canvas coverage.
 * 5. Downsample to exact-tangent Hermite cubic Bézier segments (`handle = segArc / 3`),
 *    sample all 39 Koch lessons by variable arc length, split exact de Casteljau
 *    segments, place collision-free cartographic labels, and anchor Stage 2–7
 *    markers strictly at exact arc-length stage midpoints (`trail-placement.ts`).
 */

import { LESSONS } from '../../training/sequence';
import { KOCH_TERRAIN, type KochTerrainHint, type KochTerrainTier } from './koch-terrain';
import {
  extractSplineTerrainFeatures,
  placeNodeLabels,
  placeStageDividers,
  type StageMidpointHint
} from './trail-placement';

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

export const DEFAULT_ROUTE_SEED = 0;
export const ROUTE_SEED_STORAGE_KEY = 'morsewell.learn.routeSeed';

export type TrailLabelSide = 'left' | 'right';
export type TrailLabelAnchor =
  'right' | 'left' | 'top-right' | 'bottom-right' | 'top-left' | 'bottom-left';

export interface Point2D {
  x: number;
  y: number;
}

interface CubicPiece {
  p0: Point2D;
  c1: Point2D;
  c2: Point2D;
  p3: Point2D;
}

export interface SplineSample {
  s: number;
  pieceIdx: number;
  t: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  nx: number;
  ny: number;
  kappa: number;
}

export interface SplineTerrainFeature {
  x: number;
  y: number;
  kind: 'crest' | 'valley' | 'switchback';
  strength: number;
}

export interface LabelRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface TrailNodeLayout {
  step: number;
  chars: string;
  stage: KochStage;
  tier: KochTerrainTier;
  elevation: number;
  climbScore: number;
  terrainHint?: KochTerrainHint;
  /** Compact visual disc diameter for next/locked waypoints by tier. */
  diameter: number;
  xPct: number;
  x: number;
  y: number;
  /** Cumulative arc length from Lesson 1 along the finished route spline. */
  arcLength: number;
  /** Arc length traveled along the spline from the previous lesson (0 for Lesson 1). */
  incomingArcLength: number;
  /** Unit tangent along the spline at this waypoint. */
  tx: number;
  ty: number;
  /** Chosen cartographic anchor for the inline label. */
  labelAnchor: TrailLabelAnchor;
  /** Horizontal reading side derived from labelAnchor ('left' or 'right'). */
  labelSide: TrailLabelSide;
  /** Horizontal offset from waypoint center to label anchor edge (px). */
  labelDxPx: number;
  /** Vertical offset from waypoint center for top/bottom anchors (px, 0 for left/right). */
  labelDyPx: number;
  /** Gap between waypoint disc outer edge and label edge (px). */
  labelOffsetPx: number;
  /** Safe max width inside canvas edges (px). */
  labelMaxPx: number;
  /** Estimated bounding box used for deterministic collision checks. */
  labelRect: LabelRect;
}

export interface TrailStageDivider {
  stage: KochStage;
  x: number;
  y: number;
  /** Exact arc-length coordinate on the route spline anchoring this stage marker. */
  arcLength: number;
  /** Exact point on the route spline at `arcLength`. */
  anchorX: number;
  anchorY: number;
  /** Estimated bounding box used for deterministic clearance against lesson labels. */
  labelRect: LabelRect;
  isFirst: boolean;
}

export interface TrailSegment {
  fromStep: number;
  toStep: number;
  d: string;
  arcLength: number;
  /** Lowest Y reached along this segment (may be strictly less than endpoints on hill crests). */
  minY: number;
  /** Highest Y reached along this segment (may be strictly greater than endpoints in valleys). */
  maxY: number;
}

export interface TrailPhysics {
  /** Guaranteed minimum bend radius (px) after Hermite cubic Bézier conversion. */
  minBendRadius: number;
  /** Guaranteed curvature ceiling (1 / minBendRadius, rad/px). */
  kappaMax: number;
  /** Internal integration bend radius with safety headroom so emitted Béziers obey kappaMax. */
  integrationMinRadius: number;
  /** Maximum heading deviation from straight down (radians). */
  phiMax: number;
  /** Maximum curvature rate of change |dKappa/ds| (rad/px^2). */
  jerkMax: number;
  /** Minimum Euclidean clearance between non-adjacent trail segments (px). */
  minLoopClearance: number;
  /** Minimum Euclidean clearance between any two lesson nodes (px). */
  minNodeClearance: number;
  /** Soft inner horizontal corridor fraction [xMinFrac, xMaxFrac]. */
  xMinFrac: number;
  xMaxFrac: number;
  /** Target total integrated arc length (px). */
  targetArcLength: number;
}

export interface TrailLayout {
  seed: number;
  resolvedSeed: number;
  width: number;
  totalHeight: number;
  nodeSize: number;
  totalArcLength: number;
  anchorCount: number;
  maxCurvature: number;
  kappaMax: number;
  minBendRadius: number;
  comfortScore: number;
  nodes: TrailNodeLayout[];
  dividers: TrailStageDivider[];
  segments: TrailSegment[];
  /** Dense sampled polyline of the entire finished route for collision checks & tests. */
  splineSamples: SplineSample[];
  /** Unoccupied hill crests, valley floors, and switchback spurs extracted from the spline. */
  terrainFeatures: SplineTerrainFeature[];
}

export function normalizeRouteSeed(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value) >>> 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isFinite(parsed)) return parsed >>> 0;
    }
  }
  return DEFAULT_ROUTE_SEED;
}

export function nextRouteSeed(currentSeed: number): number {
  return (normalizeRouteSeed(currentSeed) + 1) % 10000;
}

export function isSmallPunctuation(chars: string): boolean {
  return chars === '.' || chars === ',';
}

export function isTallPunctuation(chars: string): boolean {
  return chars === '/' || chars === '?';
}

function stageForStep(step: number): KochStage {
  return (
    KOCH_STAGES.find((stage) => step >= stage.startStep && step <= stage.endStep) ??
    KOCH_STAGES[KOCH_STAGES.length - 1]
  );
}

/**
 * Compact visual disc diameter for next/locked waypoints by terrain tier.
 * Active/selected waypoints use a larger diameter in the component (`56px` / `50px`),
 * unlocked past waypoints use `42px` / `40px`, and interactive buttons always keep
 * `>= 44×44px` hit area regardless of compact disc size.
 */
function nodeDiameterForTier(tier: KochTerrainTier, compact: boolean): number {
  if (tier === 'breather') return 32;
  if (tier === 'ridge') return 38;
  return compact ? 34 : 35;
}

export function trailPhysicsForViewport(
  compact: boolean,
  width = compact ? 375 : 920
): TrailPhysics {
  if (compact) {
    const minBendRadius = 62;
    const integrationMinRadius = 74;
    return {
      minBendRadius,
      kappaMax: 1 / minBendRadius,
      integrationMinRadius,
      phiMax: (78 * Math.PI) / 180,
      jerkMax: 1 / (integrationMinRadius * 72),
      minLoopClearance: 76,
      minNodeClearance: width < 340 ? 66 : 70,
      xMinFrac: 0.18,
      xMaxFrac: 0.82,
      targetArcLength: 5350
    };
  }

  const minBendRadius = 90;
  const integrationMinRadius = 108;
  return {
    minBendRadius,
    kappaMax: 1 / minBendRadius,
    integrationMinRadius,
    phiMax: (98 * Math.PI) / 180,
    jerkMax: 1 / (integrationMinRadius * 96),
    minLoopClearance: 96,
    minNodeClearance: 88,
    xMinFrac: 0.16,
    xMaxFrac: 0.84,
    targetArcLength: 6900
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Deterministic, zero-dependency 32-bit mulberry32 PRNG. */
function mulberry32(seed: number): () => number {
  let state = (seed | 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mixSeed(seed: number, attempt: number): number {
  let h = (Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(attempt + 1, 0x85ebca6b) ^ 0x517cc1b7) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Precomputes normalized cumulative arc-length fractions for all 39 Koch lessons. */
function computeLessonArcWeights(): {
  weights: number[];
  weightSum: number;
  nominalFracs: number[];
} {
  const weights: number[] = [0];
  for (let idx = 1; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const terrain = KOCH_TERRAIN[idx];
    const stage = stageForStep(step);
    // Give stage transitions extra open trail breathing room so Stage 2..7 labels
    // sit cleanly at the exact arc-length midpoint without crowding neighbor nodes.
    const stageExtra = step === stage.startStep ? 0.26 : 0;

    let w: number;
    if (terrain.tier === 'breather') {
      w = 0.54 + terrain.climbScore * 0.08;
    } else if (terrain.tier === 'ridge') {
      w = 1.46 + terrain.climbScore * 0.4;
    } else {
      w = 0.9 + terrain.climbScore * 0.26;
    }
    weights.push(w + stageExtra);
  }

  const weightSum = weights.reduce((acc, w) => acc + w, 0);
  const nominalFracs: number[] = [0];
  let accum = 0;
  for (let idx = 1; idx < weights.length; idx++) {
    accum += weights[idx] / weightSum;
    nominalFracs.push(idx === weights.length - 1 ? 1 : accum);
  }
  return { weights, weightSum, nominalFracs };
}

const LESSON_ARC_MODEL = computeLessonArcWeights();

/**
 * Smooth terrain modulation profile in [0.58, 1.24] along normalized course progress u in [0, 1].
 * Gently widens sweeping switchbacks approaching `'ridge'` lessons and calms curvature across
 * `'breather'` stretches.
 */
function kochTerrainGainAt(u: number): number {
  const sigma = 0.028;
  const invTwoSigma2 = 1 / (2 * sigma * sigma);
  let weightedSum = 0;
  let totalW = 0;

  for (let i = 0; i < KOCH_TERRAIN.length; i++) {
    const du = u - LESSON_ARC_MODEL.nominalFracs[i];
    if (Math.abs(du) > sigma * 3.2) continue;
    const w = Math.exp(-du * du * invTwoSigma2);
    const t = KOCH_TERRAIN[i];
    const localGain =
      t.tier === 'breather'
        ? 0.58
        : t.tier === 'ridge'
          ? 1.12 + t.climbScore * 0.14
          : 0.86 + t.climbScore * 0.16;
    weightedSum += w * localGain;
    totalW += w;
  }

  return totalW > 0 ? weightedSum / totalW : 0.95;
}

interface IntegratedPoint {
  s: number;
  x: number;
  y: number;
  phi: number;
  kappa: number;
}

interface CandidateCurve {
  candidateSeed: number;
  points: IntegratedPoint[];
  pieces: CubicPiece[];
  lut: SplineSample[];
  nodeSamples: SplineSample[];
  maxCurvature: number;
  comfortScore: number;
  valid: boolean;
}

const INTEGRATION_DS = 6;

function integrateCurvatureTrail(
  width: number,
  compact: boolean,
  physics: TrailPhysics,
  candidateSeed: number,
  routeSeed: number
): IntegratedPoint[] {
  const rand = mulberry32(candidateSeed);
  const ds = INTEGRATION_DS;
  const totalS = physics.targetArcLength;
  const stepCount = Math.ceil(totalS / ds);

  const xMin = width * physics.xMinFrac;
  const xMax = width * physics.xMaxFrac;
  const midX = (xMin + xMax) * 0.5;
  const halfSpan = Math.max(40, (xMax - xMin) * 0.5);

  const kappaIntMax = 1 / physics.integrationMinRadius;
  const kp = kappaIntMax / (compact ? 0.66 : 0.72);
  const kRate = 1 / (compact ? 36 : 46);
  const jerkMax = physics.jerkMax;
  const phiMax = physics.phiMax;

  // Initial position & heading: default seed 0 opens gracefully upper-left;
  // subsequent seeds alternate opening flank & sweep direction so clicking "New route"
  // immediately produces an unmistakably fresh first-screen silhouette.
  let startU: number;
  let startDir: number;
  if (routeSeed === 0) {
    startU = 0.14 + rand() * 0.14;
    startDir = 1;
  } else if (routeSeed % 3 === 1) {
    startU = 0.74 + rand() * 0.18;
    startDir = -1;
  } else if (routeSeed % 3 === 2) {
    startU = 0.4 + rand() * 0.2;
    startDir = rand() < 0.5 ? 1 : -1;
  } else {
    startU = rand() < 0.5 ? 0.1 + rand() * 0.22 : 0.68 + rand() * 0.22;
    startDir = startU < 0.5 ? 1 : -1;
  }
  let x = xMin + startU * (xMax - xMin);
  let y = compact ? 102 : 120;
  let phi = startDir * (0.34 + rand() * 0.36);
  let kappa = startDir * (0.001 + rand() * 0.0016);

  // Sum of 3 incommensurate seeded river-meander sine harmonics + slow envelope
  const baseLambda = (compact ? 740 : 1000) * (0.88 + rand() * 0.26);
  const w1 = (2 * Math.PI) / baseLambda;
  const w2 = w1 * (1.58 + rand() * 0.24);
  const w3 = w1 * (0.41 + rand() * 0.16);
  const wEnv = w1 * (0.27 + rand() * 0.12);

  const p1 = rand() * Math.PI * 2;
  const p2 = rand() * Math.PI * 2;
  const p3 = rand() * Math.PI * 2;
  const pEnv = rand() * Math.PI * 2;

  const a1 = 0.8 + rand() * 0.2;
  const a2 = 0.35 + rand() * 0.16;
  const a3 = 0.28 + rand() * 0.16;
  const waveSign = routeSeed % 2 === 1 ? -1 : 1;

  // Physics-based horizontal stopping-distance lookahead so turns begin smoothly
  // well inside the soft viewport margins regardless of canvas width (288px..1200px).
  const turnR = physics.integrationMinRadius;
  const isNarrowCompact = compact && halfSpan < turnR * 1.45;
  const effectivePhiMax = isNarrowCompact
    ? Math.min(phiMax, Math.max((62 * Math.PI) / 180, phiMax * (halfSpan / (turnR * 1.45))))
    : phiMax;
  const wallReturnPhi = effectivePhiMax * (compact ? 0.36 : 0.48);
  const driveScale = compact ? 1.12 : 1.38;
  const stopTrigger = compact ? (isNarrowCompact ? 0.52 : 0.62) : 0.74;
  const actualTrigger = compact ? (isNarrowCompact ? 0.72 : 0.8) : 0.86;

  const points: IntegratedPoint[] = [{ s: 0, x, y, phi, kappa }];

  for (let step = 1; step <= stepCount; step++) {
    const s = step * ds;
    const uCourse = s / totalS;
    const terrainGain = kochTerrainGainAt(uCourse);
    const earlyBoost = 1 + (compact ? 0.24 : 0.22) * Math.exp(-((uCourse / 0.22) ** 2));
    const envelope = 0.86 + 0.14 * Math.sin(wEnv * s + pEnv);

    const rawWave =
      waveSign *
      (a1 * Math.sin(w1 * s + p1) + a2 * Math.sin(w2 * s + p2) + a3 * Math.sin(w3 * s + p3));
    const meanderPhi =
      effectivePhiMax * Math.tanh(rawWave * terrainGain * earlyBoost * envelope * driveScale);

    // Exact stopping-distance prediction back to phi = 0 at minimum bend radius + ramp lag
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const stopDeltaX = Math.sign(sinPhi) * turnR * (1 - Math.max(0, cosPhi)) + 0.3 * turnR * sinPhi;
    const uStop = (x + stopDeltaX - midX) / halfSpan;
    const uActual = (x - midX) / halfSpan;

    const excessStop = Math.max(0, Math.abs(uStop) - stopTrigger);
    const excessActual = Math.max(0, Math.abs(uActual) - actualTrigger);
    const wallWeight = clamp(
      Math.max(
        Math.tanh(excessStop * excessStop * 4.4),
        Math.tanh(excessActual * excessActual * 11.0)
      ),
      0,
      1
    );
    const wallSide = Math.abs(uActual) > Math.abs(uStop) ? Math.sign(uActual) : Math.sign(uStop);
    const phiTarget = (1 - wallWeight) * meanderPhi + wallWeight * (-wallSide * wallReturnPhi);

    // Damped curvature steering with smooth heading-limit braking and bounded jerk
    let kappaTarget = clamp(kp * (phiTarget - phi), -kappaIntMax, kappaIntMax);
    const phiRatio = Math.abs(phi) / phiMax;
    if (phiRatio > 0.91 && Math.sign(kappaTarget) === Math.sign(phi)) {
      kappaTarget *= clamp((1 - phiRatio) / 0.09, 0, 1);
    }

    const prevPhi = phi;
    const prevKappa = kappa;
    const dKappa = clamp(kRate * (kappaTarget - kappa) * ds, -jerkMax * ds, jerkMax * ds);
    kappa = clamp(kappa + dKappa, -kappaIntMax, kappaIntMax);

    // Midpoint (RK2) integration so chord direction matches endpoint tangents to O(ds^3)
    const rawNextPhi = prevPhi + 0.5 * (prevKappa + kappa) * ds;
    let nextPhi: number;
    if (rawNextPhi > phiMax) {
      nextPhi = phiMax;
      kappa = Math.min(kappa, 0);
    } else if (rawNextPhi < -phiMax) {
      nextPhi = -phiMax;
      kappa = Math.max(kappa, 0);
    } else {
      nextPhi = rawNextPhi;
    }
    const phiMid = 0.5 * (prevPhi + nextPhi);
    x += Math.sin(phiMid) * ds;
    y += Math.cos(phiMid) * ds;
    phi = nextPhi;
    points.push({ s, x, y, phi, kappa });
  }

  return points;
}

/**
 * Downsamples the integrated curve every ~48px of arc length and emits exact-tangent
 * Hermite cubic Bézier segments using `(sin(phi), cos(phi)) * (segmentArc / 3)`.
 */
function buildHermiteCubicPieces(points: readonly IntegratedPoint[], knotStride = 8): CubicPiece[] {
  const knots: IntegratedPoint[] = [];
  for (let i = 0; i < points.length; i += knotStride) {
    knots.push(points[i]);
  }
  const lastPt = points[points.length - 1];
  if (knots[knots.length - 1] !== lastPt) {
    if (
      knots.length >= 2 &&
      lastPt.s - knots[knots.length - 1].s < knotStride * INTEGRATION_DS * 0.45
    ) {
      knots[knots.length - 1] = lastPt;
    } else {
      knots.push(lastPt);
    }
  }

  const pieces: CubicPiece[] = [];
  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i];
    const b = knots[i + 1];
    const handle = Math.max(1, b.s - a.s) / 3;

    pieces.push({
      p0: { x: a.x, y: a.y },
      c1: { x: a.x + Math.sin(a.phi) * handle, y: a.y + Math.cos(a.phi) * handle },
      c2: { x: b.x - Math.sin(b.phi) * handle, y: b.y - Math.cos(b.phi) * handle },
      p3: { x: b.x, y: b.y }
    });
  }

  return pieces;
}

function evalCubic(piece: CubicPiece, t: number): Point2D {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  return {
    x:
      uu * u * piece.p0.x + 3 * uu * t * piece.c1.x + 3 * u * tt * piece.c2.x + tt * t * piece.p3.x,
    y: uu * u * piece.p0.y + 3 * uu * t * piece.c1.y + 3 * u * tt * piece.c2.y + tt * t * piece.p3.y
  };
}

function evalCubicDerivatives(
  piece: CubicPiece,
  t: number
): { dx: number; dy: number; ddx: number; ddy: number } {
  const u = 1 - t;
  const dx =
    3 * u * u * (piece.c1.x - piece.p0.x) +
    6 * u * t * (piece.c2.x - piece.c1.x) +
    3 * t * t * (piece.p3.x - piece.c2.x);
  const dy =
    3 * u * u * (piece.c1.y - piece.p0.y) +
    6 * u * t * (piece.c2.y - piece.c1.y) +
    3 * t * t * (piece.p3.y - piece.c2.y);

  const ddx =
    6 * u * (piece.c2.x - 2 * piece.c1.x + piece.p0.x) +
    6 * t * (piece.p3.x - 2 * piece.c2.x + piece.c1.x);
  const ddy =
    6 * u * (piece.c2.y - 2 * piece.c1.y + piece.p0.y) +
    6 * t * (piece.p3.y - 2 * piece.c2.y + piece.c1.y);

  return { dx, dy, ddx, ddy };
}

function evalCubicTangentAndCurvature(
  piece: CubicPiece,
  t: number
): { tx: number; ty: number; kappa: number } {
  const { dx, dy, ddx, ddy } = evalCubicDerivatives(piece, t);
  const speed2 = dx * dx + dy * dy;
  const speed = Math.sqrt(speed2) || 1;
  const kappa = speed2 > 1e-6 ? (dx * ddy - dy * ddx) / (speed2 * speed) : 0;
  return { tx: dx / speed, ty: dy / speed, kappa };
}

function makeSplineSample(
  s: number,
  pieceIdx: number,
  t: number,
  piece: CubicPiece,
  pt = evalCubic(piece, t)
): SplineSample {
  const { tx, ty, kappa } = evalCubicTangentAndCurvature(piece, t);
  return { s, pieceIdx, t, x: pt.x, y: pt.y, tx, ty, nx: -ty, ny: tx, kappa };
}

function buildArcLengthLut(pieces: readonly CubicPiece[], stepsPerPiece = 10): SplineSample[] {
  const lut: SplineSample[] = [];
  let totalS = 0;

  for (let p = 0; p < pieces.length; p++) {
    const piece = pieces[p];
    const startStep = p === 0 ? 0 : 1;
    let prevPt = evalCubic(piece, 0);

    for (let k = startStep; k <= stepsPerPiece; k++) {
      const t = k / stepsPerPiece;
      const pt = evalCubic(piece, t);
      if (k > 0) totalS += dist(prevPt, pt);
      prevPt = pt;
      lut.push(makeSplineSample(totalS, p, t, piece, pt));
    }
  }

  return lut;
}

function downsampleLut(lut: readonly SplineSample[], minSpacing: number): SplineSample[] {
  const out: SplineSample[] = [];
  let lastS = -999;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].s - lastS >= minSpacing || i === lut.length - 1) {
      out.push(lut[i]);
      lastS = lut[i].s;
    }
  }
  return out;
}

function sampleLutAtLength(
  lut: readonly SplineSample[],
  pieces: readonly CubicPiece[],
  targetS: number
): SplineSample {
  if (targetS <= 0) return lut[0];
  const last = lut[lut.length - 1];
  if (targetS >= last.s) return last;

  let lo = 0;
  let hi = lut.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (lut[mid].s <= targetS) lo = mid;
    else hi = mid;
  }

  const a = lut[lo];
  const b = lut[hi];
  const alpha = clamp((targetS - a.s) / Math.max(1e-6, b.s - a.s), 0, 1);

  const pieceIdx = b.pieceIdx;
  const tStart = a.pieceIdx === pieceIdx ? a.t : 0;
  const t = tStart + (b.t - tStart) * alpha;
  return makeSplineSample(targetS, pieceIdx, t, pieces[pieceIdx]);
}

function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Exact de Casteljau subdivision of a cubic Bézier piece at parameter t in [0, 1]. */
function splitCubic(piece: CubicPiece, t: number): [CubicPiece, CubicPiece] {
  const m0 = lerpPoint(piece.p0, piece.c1, t);
  const m1 = lerpPoint(piece.c1, piece.c2, t);
  const m2 = lerpPoint(piece.c2, piece.p3, t);
  const q0 = lerpPoint(m0, m1, t);
  const q1 = lerpPoint(m1, m2, t);
  const r = lerpPoint(q0, q1, t);

  return [
    { p0: piece.p0, c1: m0, c2: q0, p3: r },
    { p0: r, c1: q1, c2: m2, p3: piece.p3 }
  ];
}

function subCubic(piece: CubicPiece, t0: number, t1: number): CubicPiece {
  const a = clamp(t0, 0, 1);
  const b = clamp(t1, a, 1);
  if (a <= 1e-6 && b >= 1 - 1e-6) return piece;
  const [, right] = splitCubic(piece, a);
  if (b >= 1 - 1e-6) return right;
  const [mid] = splitCubic(right, (b - a) / Math.max(1e-6, 1 - a));
  return mid;
}

/**
 * Extracts an exact compound cubic Bézier SVG path along the finished spline
 * between two arc-length samples, plus the true min/max Y traversed.
 */
function buildSplineSegment(
  pieces: readonly CubicPiece[],
  lut: readonly SplineSample[],
  fromSample: SplineSample,
  toSample: SplineSample
): { d: string; minY: number; maxY: number } {
  const subPieces: CubicPiece[] = [];

  if (fromSample.pieceIdx === toSample.pieceIdx) {
    subPieces.push(subCubic(pieces[fromSample.pieceIdx], fromSample.t, toSample.t));
  } else {
    if (fromSample.t < 1 - 1e-5) {
      subPieces.push(subCubic(pieces[fromSample.pieceIdx], fromSample.t, 1));
    }
    for (let idx = fromSample.pieceIdx + 1; idx < toSample.pieceIdx; idx++) {
      subPieces.push(pieces[idx]);
    }
    if (toSample.t > 1e-5) {
      subPieces.push(subCubic(pieces[toSample.pieceIdx], 0, toSample.t));
    }
  }

  // Snap exact start and end coordinates to the waypoint positions to 0.1px precision.
  if (subPieces.length > 0) {
    subPieces[0] = { ...subPieces[0], p0: { x: fromSample.x, y: fromSample.y } };
    const lastIdx = subPieces.length - 1;
    subPieces[lastIdx] = { ...subPieces[lastIdx], p3: { x: toSample.x, y: toSample.y } };
  }

  const cmds: string[] = [`M ${fromSample.x.toFixed(1)} ${fromSample.y.toFixed(1)}`];
  for (const sp of subPieces) {
    cmds.push(
      `C ${sp.c1.x.toFixed(1)} ${sp.c1.y.toFixed(1)}, ${sp.c2.x.toFixed(1)} ${sp.c2.y.toFixed(1)}, ${sp.p3.x.toFixed(1)} ${sp.p3.y.toFixed(1)}`
    );
  }

  let minY = Math.min(fromSample.y, toSample.y);
  let maxY = Math.max(fromSample.y, toSample.y);
  for (let i = 0; i < lut.length; i++) {
    const pt = lut[i];
    if (pt.s < fromSample.s) continue;
    if (pt.s > toSample.s) break;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  return { d: cmds.join(' '), minY, maxY };
}

/**
 * Computes variable arc-length positions for all 39 Koch lessons along the
 * finished spline driven strictly by `koch-terrain.ts` (`breather` < `standard` < `ridge`),
 * followed by a gentle Euclidean clearance nudge preserving tier invariants.
 */
function placeWaypointsByArcLength(
  lut: readonly SplineSample[],
  pieces: readonly CubicPiece[],
  physics: TrailPhysics,
  compact: boolean
): SplineSample[] {
  const totalS = lut[lut.length - 1].s;
  const { weights, weightSum } = LESSON_ARC_MODEL;

  const arcLengths: number[] = [0];
  let accum = 0;
  for (let idx = 1; idx < weights.length; idx++) {
    accum += (weights[idx] / weightSum) * totalS;
    arcLengths.push(idx === weights.length - 1 ? totalS : accum);
  }

  const baseUnit = totalS / weightSum;
  const maxBreatherSpan = baseUnit * 0.78;
  const minRidgeSpan = baseUnit * 1.32;
  const minAnySpan = compact ? 70 : 88;
  const minEuclidDist = physics.minNodeClearance;

  const isValidSpan = (k: number, span: number): boolean => {
    if (span < minAnySpan) return false;
    const tier = KOCH_TERRAIN[k].tier;
    if (tier === 'breather' && span > maxBreatherSpan) return false;
    if (tier === 'ridge' && span < minRidgeSpan) return false;
    return true;
  };

  const samples = arcLengths.map((s) => sampleLutAtLength(lut, pieces, s));
  const minDistToOther = (pt: Point2D, skipIdx: number): number => {
    let nearest = Infinity;
    for (let j = 0; j < samples.length; j++) {
      if (j === skipIdx) continue;
      const d = dist(pt, samples[j]);
      if (d < nearest) nearest = d;
    }
    return nearest;
  };

  for (let pass = 0; pass < 3; pass++) {
    let adjusted = false;
    for (let i = 1; i < samples.length - 1; i++) {
      const nearest = minDistToOther(samples[i], i);
      if (nearest >= minEuclidDist) continue;

      let bestS = arcLengths[i];
      let bestMinDist = nearest;
      const maxNudge = Math.min(34, (arcLengths[i + 1] - arcLengths[i - 1]) * 0.14);

      for (let delta = -maxNudge; delta <= maxNudge; delta += 4) {
        if (Math.abs(delta) < 1) continue;
        const candS = arcLengths[i] + delta;
        if (
          !isValidSpan(i, candS - arcLengths[i - 1]) ||
          !isValidSpan(i + 1, arcLengths[i + 1] - candS)
        ) {
          continue;
        }

        const candNearest = minDistToOther(sampleLutAtLength(lut, pieces, candS), i);
        if (candNearest > bestMinDist + 1) {
          bestMinDist = candNearest;
          bestS = candS;
        }
      }

      if (bestS !== arcLengths[i]) {
        arcLengths[i] = bestS;
        samples[i] = sampleLutAtLength(lut, pieces, bestS);
        adjusted = true;
      }
    }
    if (!adjusted) break;
  }

  return samples;
}

/**
 * Computes minimum Euclidean distance between any two non-adjacent samples on a
 * route polyline whose arc-length separation exceeds `minArcGap`.
 */
export function minNonAdjacentSplineClearance(
  samples: readonly Pick<SplineSample, 's' | 'x' | 'y'>[],
  minArcGap: number
): number {
  let minDist = Infinity;
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const a = samples[i];
    for (let j = i + 1; j < n; j++) {
      const b = samples[j];
      if (b.s - a.s <= minArcGap) continue;
      const dy = Math.abs(b.y - a.y);
      if (dy >= minDist) continue;
      const dx = Math.abs(b.x - a.x);
      if (dx >= minDist) continue;
      const d = Math.hypot(dx, dy);
      if (d < minDist) minDist = d;
    }
  }
  return minDist;
}

/**
 * Checks whether a 2D polyline has any non-adjacent segment self-intersections.
 * Exported for deterministic geometric verification in unit tests.
 */
export function hasPolylineSelfIntersection(points: readonly Point2D[], minIndexGap = 6): boolean {
  const ccw = (a: Point2D, b: Point2D, c: Point2D) =>
    (c.y - a.y) * (b.x - a.x) - (b.y - a.y) * (c.x - a.x);

  const intersects = (a: Point2D, b: Point2D, c: Point2D, d: Point2D) => {
    const d1 = ccw(a, b, c);
    const d2 = ccw(a, b, d);
    const d3 = ccw(c, d, a);
    const d4 = ccw(c, d, b);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const aMinX = Math.min(a.x, b.x);
    const aMaxX = Math.max(a.x, b.x);
    const aMinY = Math.min(a.y, b.y);
    const aMaxY = Math.max(a.y, b.y);

    for (let j = i + minIndexGap; j < points.length - 1; j++) {
      const c = points[j];
      const d = points[j + 1];
      if (
        Math.max(c.x, d.x) < aMinX ||
        Math.min(c.x, d.x) > aMaxX ||
        Math.max(c.y, d.y) < aMinY ||
        Math.min(c.y, d.y) > aMaxY
      ) {
        continue;
      }
      if (intersects(a, b, c, d)) return true;
    }
  }
  return false;
}

function minPairwiseNodeDistance(samples: readonly Point2D[]): number {
  let minPair = Infinity;
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      const d = dist(samples[i], samples[j]);
      if (d < minPair) minPair = d;
    }
  }
  return minPair;
}

function xPctSpan(
  samples: readonly SplineSample[],
  startIdx: number,
  endIdx: number,
  width: number
): number {
  let minPct = Infinity;
  let maxPct = -Infinity;
  for (let i = startIdx; i < endIdx; i++) {
    const pct = (samples[i].x / width) * 100;
    if (pct < minPct) minPct = pct;
    if (pct > maxPct) maxPct = pct;
  }
  return maxPct - minPct;
}

function coeffOfVariation(
  values: readonly number[],
  minMean: number
): { mean: number; cv: number } {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / values.length;
  return { mean, cv: Math.sqrt(variance) / Math.max(minMean, mean) };
}

function checkHardConstraints(
  width: number,
  compact: boolean,
  physics: TrailPhysics,
  coarse: readonly SplineSample[],
  nodeSamples: readonly SplineSample[],
  maxCurvature: number,
  minXPct: number,
  maxXPct: number
): { valid: boolean; loopClearance: number; minNodePairDist: number } {
  let minNodePct = Infinity;
  let maxNodePct = -Infinity;
  for (const n of nodeSamples) {
    const pct = (n.x / width) * 100;
    if (pct < minNodePct) minNodePct = pct;
    if (pct > maxNodePct) maxNodePct = pct;
  }

  const withinBounds =
    maxCurvature <= physics.kappaMax + 1e-6 &&
    minXPct >= (compact ? 14 : 12) &&
    maxXPct <= (compact ? 86 : 88) &&
    minNodePct <= (compact ? 24 : 22) &&
    maxNodePct >= (compact ? 76 : 78);

  if (!withinBounds || hasPolylineSelfIntersection(coarse, 4)) {
    return { valid: false, loopClearance: 0, minNodePairDist: Infinity };
  }

  const loopClearance = minNonAdjacentSplineClearance(coarse, 2.5 * physics.minBendRadius);
  if (loopClearance < physics.minLoopClearance) {
    return { valid: false, loopClearance, minNodePairDist: Infinity };
  }

  const minNodePairDist = minPairwiseNodeDistance(nodeSamples);
  if (minNodePairDist < physics.minNodeClearance) {
    return { valid: false, loopClearance, minNodePairDist };
  }

  const minStageDrop = compact ? 80 : 52;
  for (let sIdx = 1; sIdx < KOCH_STAGES.length; sIdx++) {
    const { startStep } = KOCH_STAGES[sIdx];
    if (nodeSamples[startStep - 1].y - nodeSamples[startStep - 2].y < minStageDrop) {
      return { valid: false, loopClearance, minNodePairDist };
    }
  }

  return { valid: true, loopClearance, minNodePairDist };
}

function scoreVariety(points: readonly IntegratedPoint[], compact: boolean): number {
  const lobeLengths: number[] = [];
  const lobePeakCurvatures: number[] = [];
  let lobeStartS = 0;
  let lobePeakK = 0;
  let prevSign = Math.sign(points[0].kappa);

  for (let i = 1; i < points.length; i++) {
    const k = points[i].kappa;
    const absK = Math.abs(k);
    if (absK > lobePeakK) lobePeakK = absK;
    const sign = Math.abs(k) < 1e-5 ? prevSign : Math.sign(k);
    if (prevSign !== 0 && sign !== 0 && sign !== prevSign) {
      const len = points[i].s - lobeStartS;
      if (len > 40) {
        lobeLengths.push(len);
        lobePeakCurvatures.push(lobePeakK);
      }
      lobeStartS = points[i].s;
      lobePeakK = absK;
    }
    if (sign !== 0) prevSign = sign;
  }

  if (lobeLengths.length < 6) return -2.0;

  const { mean: meanLen, cv: cvLen } = coeffOfVariation(lobeLengths, 1);
  const { cv: cvPeak } = coeffOfVariation(lobePeakCurvatures, 1e-5);
  const idealLen = compact ? 330 : 440;
  const lenPenalty = Math.abs(meanLen - idealLen) / idealLen;

  let score = clamp(cvLen, 0, 0.65) * 1.4 + clamp(cvPeak, 0, 0.55) * 0.9 - lenPenalty * 1.1;
  if (cvLen < 0.14) score -= 1.2;
  if (lobeLengths.length > (compact ? 26 : 24)) score -= 0.8;
  return score;
}

function scoreEarlySweep(
  points: readonly IntegratedPoint[],
  nodeSamples: readonly SplineSample[],
  width: number,
  compact: boolean,
  physics: TrailPhysics
): { earlySweepBonus: number; earlyStraightPenalty: number; earlyRunPenalty: number } {
  const earlyEndS = nodeSamples[10].s;
  let earlyStraightRun = 0;
  let maxEarlyStraightRun = 0;
  let earlyKappaSqSum = 0;
  let earlyPtCount = 0;
  let earlyInflections = 0;
  let earlyPrevSign = 0;
  let earlyLobeRun = 0;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (pt.s > earlyEndS) break;
    const absK = Math.abs(pt.kappa);
    earlyKappaSqSum += absK * absK;
    earlyPtCount++;
    if (absK < physics.kappaMax * 0.18) {
      earlyStraightRun += INTEGRATION_DS;
      if (earlyStraightRun > maxEarlyStraightRun) maxEarlyStraightRun = earlyStraightRun;
    } else {
      earlyStraightRun = 0;
    }
    const sign = absK < physics.kappaMax * 0.1 ? 0 : Math.sign(pt.kappa);
    if (sign === 0) continue;
    if (earlyPrevSign === 0) {
      earlyPrevSign = sign;
      earlyLobeRun = INTEGRATION_DS;
    } else if (sign === earlyPrevSign) {
      earlyLobeRun += INTEGRATION_DS;
    } else if (earlyLobeRun >= 60) {
      earlyInflections++;
      earlyPrevSign = sign;
      earlyLobeRun = INTEGRATION_DS;
    }
  }

  const earlyRmsNorm =
    Math.sqrt(earlyKappaSqSum / Math.max(1, earlyPtCount)) / Math.max(1e-6, physics.kappaMax);
  const straightLimit = compact ? 130 : 155;
  const earlyStraightPenalty =
    Math.max(0, maxEarlyStraightRun - straightLimit) / 75 + Math.max(0, 0.36 - earlyRmsNorm) * 4.8;

  let earlyRunPenalty = 0;
  const minLateralRun4 = width * (compact ? 0.16 : 0.14);
  for (let i = 0; i <= 6; i++) {
    let minX = Infinity;
    let maxX = -Infinity;
    let totalTurn = 0;
    for (let k = 0; k < 4; k++) {
      const sample = nodeSamples[i + k];
      if (sample.x < minX) minX = sample.x;
      if (sample.x > maxX) maxX = sample.x;
      if (k < 3) {
        const next = nodeSamples[i + k + 1];
        totalTurn += Math.abs(Math.atan2(next.tx, next.ty) - Math.atan2(sample.tx, sample.ty));
      }
    }
    const xSpan4 = maxX - minX;
    if (xSpan4 < minLateralRun4) {
      earlyRunPenalty += ((minLateralRun4 - xSpan4) / minLateralRun4) * 3.0;
    }
    if (totalTurn < 0.62) {
      earlyRunPenalty += (0.62 - totalTurn) * 3.6;
    }
  }

  const earlyLateralSpan = xPctSpan(nodeSamples, 0, 11, width);
  const earlySweepBonus =
    clamp(earlyLateralSpan / (compact ? 50 : 54), 0, 1.15) * 0.95 +
    (earlyInflections >= 1 ? 0.6 : -0.8) +
    (earlyInflections >= 2 ? 0.4 : 0);

  return { earlySweepBonus, earlyStraightPenalty, earlyRunPenalty };
}

/**
 * Evaluates a curvature-space candidate against hard clearance constraints
 * and computes its mathematical comfort score.
 */
function evaluateCandidate(
  width: number,
  compact: boolean,
  physics: TrailPhysics,
  candidateSeed: number,
  routeSeed: number
): CandidateCurve {
  const points = integrateCurvatureTrail(width, compact, physics, candidateSeed, routeSeed);
  const pieces = buildHermiteCubicPieces(points, 7);
  const lut = buildArcLengthLut(pieces, 8);

  let maxCurvature = 0;
  let minXPct = Infinity;
  let maxXPct = -Infinity;
  let meanXPctSum = 0;
  for (let i = 0; i < lut.length; i++) {
    const absK = Math.abs(lut[i].kappa);
    if (absK > maxCurvature) maxCurvature = absK;
    const xPct = (lut[i].x / width) * 100;
    if (xPct < minXPct) minXPct = xPct;
    if (xPct > maxXPct) maxXPct = xPct;
    meanXPctSum += xPct;
  }

  const coarse = downsampleLut(lut, 18);
  const nodeSamples = placeWaypointsByArcLength(lut, pieces, physics, compact);
  const { valid, loopClearance, minNodePairDist } = checkHardConstraints(
    width,
    compact,
    physics,
    coarse,
    nodeSamples,
    maxCurvature,
    minXPct,
    maxXPct
  );

  // Comfort scoring (higher is better):
  let jerkSqSum = 0;
  for (let i = 1; i < points.length; i++) {
    const dk = points[i].kappa - points[i - 1].kappa;
    jerkSqSum += dk * dk;
  }
  const normalizedJerk = jerkSqSum / (points.length * physics.kappaMax * physics.kappaMax);
  const varietyScore = scoreVariety(points, compact);

  const centerBiasPenalty = Math.abs(meanXPctSum / Math.max(1, lut.length) - 50) * 0.06;
  let stageBalanceScore = 0;
  for (const stage of KOCH_STAGES) {
    const stageSpan = xPctSpan(nodeSamples, stage.startStep - 1, stage.endStep, width);
    stageBalanceScore += clamp(stageSpan / 45, 0, 1.1) * 0.22;
  }

  const clearanceBonus =
    clamp((loopClearance - physics.minLoopClearance) / 80, 0, 0.6) +
    clamp((minNodePairDist - physics.minNodeClearance) / 40, 0, 0.4);

  const { earlySweepBonus, earlyStraightPenalty, earlyRunPenalty } = scoreEarlySweep(
    points,
    nodeSamples,
    width,
    compact,
    physics
  );

  const comfortScore =
    10 -
    normalizedJerk * 180 +
    varietyScore +
    stageBalanceScore +
    clearanceBonus -
    centerBiasPenalty +
    earlySweepBonus -
    earlyStraightPenalty -
    earlyRunPenalty;

  return {
    candidateSeed,
    points,
    pieces,
    lut,
    nodeSamples,
    maxCurvature,
    comfortScore,
    valid
  };
}

/**
 * Runs fast deterministic rejection sampling over candidate sub-seeds for a
 * requested `seed`, selecting the highest-comfort valid route.
 */
function selectBestComfortCurve(
  width: number,
  compact: boolean,
  physics: TrailPhysics,
  seed: number
): CandidateCurve {
  const maxPrimaryAttempts = 16;
  let bestValid: CandidateCurve | null = null;
  let bestFallback: CandidateCurve | null = null;

  for (let attempt = 0; attempt < 64; attempt++) {
    if (attempt === maxPrimaryAttempts && bestValid) break;
    const cand = evaluateCandidate(width, compact, physics, mixSeed(seed, attempt), seed);
    if (cand.valid) {
      if (!bestValid || cand.comfortScore > bestValid.comfortScore) bestValid = cand;
      if (attempt >= maxPrimaryAttempts) break;
    } else if (!bestFallback || cand.comfortScore > bestFallback.comfortScore) {
      bestFallback = cand;
    }
  }

  return bestValid ?? bestFallback!;
}

/**
 * Builds the complete G2-smooth curvature-space topographic trail layout for a
 * given viewport width, compact mode, and deterministic route seed.
 */
export function buildTrailLayout(
  widthPx: number,
  compact: boolean,
  seed = DEFAULT_ROUTE_SEED
): TrailLayout {
  const width = Math.max(240, Math.round(widthPx));
  const normalizedSeed = normalizeRouteSeed(seed);
  const nodeSize = nodeDiameterForTier('standard', compact);
  const bottomPad = compact ? 92 : 112;
  const physics = trailPhysicsForViewport(compact, width);

  // Step A: Curvature-space integration + fast mathematical comfort filter
  const winner = selectBestComfortCurve(width, compact, physics, normalizedSeed);
  const { pieces, lut, nodeSamples } = winner;
  const totalArcLength = lut[lut.length - 1].s;

  let maxSplineY = 0;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].y > maxSplineY) maxSplineY = lut[i].y;
  }
  const totalHeight = Math.ceil(maxSplineY + bottomPad);
  const collisionPolyline = downsampleLut(lut, 7);
  const sampleAtLength = (s: number) => sampleLutAtLength(lut, pieces, s);

  // Precompute exact Stage 2..7 transition midpoints shared by label and divider placement
  const stageMidpoints: StageMidpointHint[] = KOCH_STAGES.slice(1).map((stage) => {
    const prevIdx = stage.startStep - 2;
    const nextIdx = stage.startStep - 1;
    const prevS = nodeSamples[prevIdx].s;
    const midS = prevS + (nodeSamples[nextIdx].s - prevS) * 0.5;
    return { stage, prevIdx, nextIdx, midS, midPt: sampleAtLength(midS) };
  });

  // Step B: Collision-free 6-anchor cartographic label placement (with mutual relaxation)
  const labelResults = placeNodeLabels(
    nodeSamples,
    collisionPolyline,
    stageMidpoints,
    width,
    totalHeight,
    compact
  );

  const labelOffsetPx = compact ? 9 : 12;
  const nodes: TrailNodeLayout[] = LESSONS.map((chars, idx) => {
    const step = idx + 1;
    const terrain = KOCH_TERRAIN[idx];
    const sample = nodeSamples[idx];
    const label = labelResults[idx];
    return {
      step,
      chars,
      stage: stageForStep(step),
      tier: terrain.tier,
      elevation: terrain.elevation,
      climbScore: terrain.climbScore,
      terrainHint: terrain.terrainHint,
      diameter: nodeDiameterForTier(terrain.tier, compact),
      xPct: Math.round((sample.x / width) * 100 * 100) / 100,
      x: sample.x,
      y: sample.y,
      arcLength: sample.s,
      incomingArcLength: idx > 0 ? sample.s - nodeSamples[idx - 1].s : 0,
      tx: sample.tx,
      ty: sample.ty,
      labelAnchor: label.anchor,
      labelSide: label.side,
      labelDxPx: label.dxPx,
      labelDyPx: label.dyPx,
      labelOffsetPx,
      labelMaxPx: label.maxPx,
      labelRect: label.rect
    };
  });

  // Step C: Exact de Casteljau cubic Bézier segments split at the 39 arc-length nodes
  const segments: TrailSegment[] = [];
  for (let idx = 0; idx < nodes.length - 1; idx++) {
    const fromSample = nodeSamples[idx];
    const toSample = nodeSamples[idx + 1];
    const seg = buildSplineSegment(pieces, lut, fromSample, toSample);
    segments.push({
      fromStep: nodes[idx].step,
      toStep: nodes[idx + 1].step,
      d: seg.d,
      arcLength: toSample.s - fromSample.s,
      minY: seg.minY,
      maxY: seg.maxY
    });
  }

  // Step D: Exact arc-length midpoint stage markers + spline-coupled terrain features
  const dividers = placeStageDividers(
    nodes,
    collisionPolyline,
    stageMidpoints,
    KOCH_STAGES[0],
    width,
    totalHeight,
    compact,
    sampleAtLength
  );
  const terrainFeatures = extractSplineTerrainFeatures(lut, nodeSamples, physics);

  return {
    seed: normalizedSeed,
    resolvedSeed: winner.candidateSeed,
    width,
    totalHeight,
    nodeSize,
    totalArcLength,
    anchorCount: pieces.length + 1,
    maxCurvature: winner.maxCurvature,
    kappaMax: physics.kappaMax,
    minBendRadius: winner.maxCurvature > 1e-6 ? 1 / winner.maxCurvature : Infinity,
    comfortScore: winner.comfortScore,
    nodes,
    dividers,
    segments,
    splineSamples: collisionPolyline,
    terrainFeatures
  };
}
