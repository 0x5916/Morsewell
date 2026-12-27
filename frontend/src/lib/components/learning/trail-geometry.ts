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
 *    markers strictly at exact arc-length stage midpoints.
 */

import { LESSONS } from '../../training/sequence';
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

export const DEFAULT_ROUTE_SEED = 0;
export const ROUTE_SEED_STORAGE_KEY = 'morsewell.learn.routeSeed';

export type TrailLabelSide = 'left' | 'right';
export type TrailLabelAnchor =
  'right' | 'left' | 'top-right' | 'bottom-right' | 'top-left' | 'bottom-left';

export interface Point2D {
  x: number;
  y: number;
}

export interface CubicPiece {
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
  /** Legacy alias for gap from outer edge. */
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
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed >>> 0;
    }
  }
  return DEFAULT_ROUTE_SEED;
}

export function nextRouteSeed(currentSeed: number): number {
  const normalized = normalizeRouteSeed(currentSeed);
  return (normalized + 1) % 10000;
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

/**
 * Compact visual disc diameter for next/locked waypoints by terrain tier.
 * Active/selected waypoints use a larger diameter in the component (`56px` / `50px`),
 * unlocked past waypoints use `42px` / `40px`, and interactive buttons always keep
 * `>= 44×44px` hit area regardless of compact disc size.
 */
export function nodeDiameterForTier(tier: KochTerrainTier, compact: boolean): number {
  if (compact) {
    if (tier === 'breather') return 32;
    if (tier === 'ridge') return 38;
    return 34;
  }
  if (tier === 'breather') return 32;
  if (tier === 'ridge') return 38;
  return 35;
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
export function mulberry32(seed: number): () => number {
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
 * Gently widens sweeping switchbacks approaching `'ridge'` lessons (`.`, `0`, `,`, `/`, `?`, `H`, `6`)
 * and calms curvature across `'breather'` stretches (`A`, `T`, `I`, `N`, `E`).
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
  // so the route glides organically without repeating like a metronome.
  const baseLambda = (compact ? 740 : 1000) * (0.88 + rand() * 0.26);
  const w1 = (2 * Math.PI) / baseLambda;
  const w2 = w1 * (1.58 + rand() * 0.24); // near golden-ratio incommensurate
  const w3 = w1 * (0.41 + rand() * 0.16); // slow scenic lateral drift
  const wEnv = w1 * (0.27 + rand() * 0.12);

  const p1 = rand() * Math.PI * 2;
  const p2 = rand() * Math.PI * 2;
  const p3 = rand() * Math.PI * 2;
  const pEnv = rand() * Math.PI * 2;

  const a1 = 0.8 + rand() * 0.2;
  const a2 = 0.35 + rand() * 0.16;
  const a3 = 0.28 + rand() * 0.16;
  const waveSign = routeSeed === 0 ? 1 : routeSeed % 2 === 1 ? -1 : 1;

  // Physics-based horizontal stopping-distance lookahead so turns begin smoothly
  // well inside the soft viewport margins regardless of canvas width (288px..1200px).
  const turnR = physics.integrationMinRadius;
  // On ultra-narrow viewports (e.g. 288px-315px), gently cap meander angle so the
  // minimum bend radius stopping arc fits comfortably inside [16%..84%].
  const effectivePhiMax =
    compact && halfSpan < turnR * 1.45
      ? Math.min(phiMax, Math.max((62 * Math.PI) / 180, phiMax * (halfSpan / (turnR * 1.45))))
      : phiMax;
  const wallReturnPhi = effectivePhiMax * (compact ? 0.36 : 0.48);
  const driveScale = compact ? 1.12 : 1.38;
  const stopTrigger = compact ? (halfSpan < turnR * 1.45 ? 0.52 : 0.62) : 0.74;
  const actualTrigger = compact ? (halfSpan < turnR * 1.45 ? 0.72 : 0.8) : 0.86;

  const points: IntegratedPoint[] = [{ s: 0, x, y, phi, kappa }];

  for (let step = 1; step <= stepCount; step++) {
    const s = step * ds;
    const uCourse = s / totalS;
    const terrainGain = kochTerrainGainAt(uCourse);
    // Gently enrich meander harmonic engagement across Stages 1–2 (Lessons 1–11),
    // where there are no ridge climbs yet, so opening routes glide with a cursive
    // sweep instead of running diagonally or vertically straight.
    const earlyBoost = 1 + (compact ? 0.24 : 0.22) * Math.exp(-((uCourse / 0.22) ** 2));
    const envelope = 0.86 + 0.14 * Math.sin(wEnv * s + pEnv);

    const rawWave =
      waveSign *
      (a1 * Math.sin(w1 * s + p1) + a2 * Math.sin(w2 * s + p2) + a3 * Math.sin(w3 * s + p3));
    const meanderPhi =
      effectivePhiMax * Math.tanh(rawWave * terrainGain * earlyBoost * envelope * driveScale);

    // Exact stopping-distance prediction: how far laterally the trail will travel
    // while turning back to phi = 0 at minimum bend radius plus curvature-ramp lag.
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const stopDeltaX = Math.sign(sinPhi) * turnR * (1 - Math.max(0, cosPhi)) + 0.3 * turnR * sinPhi;
    const xStop = x + stopDeltaX;
    const uStop = (xStop - midX) / halfSpan;
    const uActual = (x - midX) / halfSpan;

    const excessStop = Math.max(0, Math.abs(uStop) - stopTrigger);
    const excessActual = Math.max(0, Math.abs(uActual) - actualTrigger);
    const stopPush = Math.tanh(excessStop * excessStop * 4.4);
    const actualPush = Math.tanh(excessActual * excessActual * 11.0);
    const wallWeight = clamp(Math.max(stopPush, actualPush), 0, 1);
    const wallSide = Math.abs(uActual) > Math.abs(uStop) ? Math.sign(uActual) : Math.sign(uStop);
    const wallTargetPhi = -wallSide * wallReturnPhi;

    const phiTarget = (1 - wallWeight) * meanderPhi + wallWeight * wallTargetPhi;

    // Damped curvature steering with smooth heading-limit braking and bounded jerk
    let kappaTarget = clamp(kp * (phiTarget - phi), -kappaIntMax, kappaIntMax);
    const phiRatio = Math.abs(phi) / phiMax;
    if (phiRatio > 0.91 && Math.sign(kappaTarget) === Math.sign(phi)) {
      const brake = clamp((1 - phiRatio) / 0.09, 0, 1);
      kappaTarget *= brake;
    }

    const prevPhi = phi;
    const prevKappa = kappa;
    const rawDKappa = kRate * (kappaTarget - kappa) * ds;
    const dKappa = clamp(rawDKappa, -jerkMax * ds, jerkMax * ds);
    kappa = clamp(kappa + dKappa, -kappaIntMax, kappaIntMax);

    // Midpoint (RK2) integration so chord direction matches endpoint tangents to O(ds^3)
    // and Hermite cubic Bézier conversion preserves exact curvature bounds without overshoot.
    const kappaMid = 0.5 * (prevKappa + kappa);
    const rawNextPhi = prevPhi + kappaMid * ds;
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
    // Avoid a tiny final sliver knot that could distort Hermite handle ratio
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
    const segArc = Math.max(1, b.s - a.s);
    const handle = segArc / 3;

    const p0: Point2D = { x: a.x, y: a.y };
    const c1: Point2D = {
      x: a.x + Math.sin(a.phi) * handle,
      y: a.y + Math.cos(a.phi) * handle
    };
    const c2: Point2D = {
      x: b.x - Math.sin(b.phi) * handle,
      y: b.y - Math.cos(b.phi) * handle
    };
    const p3: Point2D = { x: b.x, y: b.y };

    pieces.push({ p0, c1, c2, p3 });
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
      if (k > 0) {
        totalS += dist(prevPt, pt);
      }
      prevPt = pt;
      const { tx, ty, kappa } = evalCubicTangentAndCurvature(piece, t);
      lut.push({
        s: totalS,
        pieceIdx: p,
        t,
        x: pt.x,
        y: pt.y,
        tx,
        ty,
        nx: -ty,
        ny: tx,
        kappa
      });
    }
  }

  return lut;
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
  const span = Math.max(1e-6, b.s - a.s);
  const alpha = clamp((targetS - a.s) / span, 0, 1);

  const pieceIdx = b.pieceIdx;
  const tStart = a.pieceIdx === pieceIdx ? a.t : 0;
  const t = tStart + (b.t - tStart) * alpha;
  const pt = evalCubic(pieces[pieceIdx], t);
  const { tx, ty, kappa } = evalCubicTangentAndCurvature(pieces[pieceIdx], t);

  return {
    s: targetS,
    pieceIdx,
    t,
    x: pt.x,
    y: pt.y,
    tx,
    ty,
    nx: -ty,
    ny: tx,
    kappa
  };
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
  const localT = (b - a) / Math.max(1e-6, 1 - a);
  const [mid] = splitCubic(right, localT);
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

  // Snap exact start and end coordinates to the waypoint positions so SVG path
  // endpoints match node centers to 0.1px precision.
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

  const isValidArcLengths = (arr: readonly number[], idx: number): boolean => {
    const checkSpan = (k: number) => {
      if (k <= 0 || k >= arr.length) return true;
      const span = arr[k] - arr[k - 1];
      if (span < minAnySpan) return false;
      const tier = KOCH_TERRAIN[k].tier;
      if (tier === 'breather' && span > maxBreatherSpan) return false;
      if (tier === 'ridge' && span < minRidgeSpan) return false;
      return true;
    };
    return checkSpan(idx) && checkSpan(idx + 1);
  };

  const samples = arcLengths.map((s) => sampleLutAtLength(lut, pieces, s));

  for (let pass = 0; pass < 3; pass++) {
    let adjusted = false;
    for (let i = 1; i < samples.length - 1; i++) {
      let nearest = Infinity;
      for (let j = 0; j < samples.length; j++) {
        if (i === j) continue;
        const d = dist(samples[i], samples[j]);
        if (d < nearest) nearest = d;
      }
      if (nearest >= minEuclidDist) continue;

      let bestS = arcLengths[i];
      let bestMinDist = nearest;
      const maxNudge = Math.min(34, (arcLengths[i + 1] - arcLengths[i - 1]) * 0.14);

      for (let delta = -maxNudge; delta <= maxNudge; delta += 4) {
        if (Math.abs(delta) < 1) continue;
        const candS = arcLengths[i] + delta;
        const prevVal = arcLengths[i];
        arcLengths[i] = candS;
        const ok = isValidArcLengths(arcLengths, i);
        arcLengths[i] = prevVal;
        if (!ok) continue;

        const candPt = sampleLutAtLength(lut, pieces, candS);
        let candNearest = Infinity;
        for (let j = 0; j < samples.length; j++) {
          if (i === j) continue;
          const d = dist(candPt, samples[j]);
          if (d < candNearest) candNearest = d;
        }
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

/**
 * Evaluates a curvature-space candidate against hard clearance constraints
 * and computes its mathematical comfort score (low curvature jerk, comfortable
 * bend variety, balanced left-to-right canvas coverage across all 7 stages).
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

  // Measure exact peak curvature on the emitted Hermite cubic Bézier curve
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

  // Coarse ~18px polyline for fast self-intersection and non-adjacent clearance tests
  const coarse: SplineSample[] = [];
  let lastS = -999;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].s - lastS >= 18 || i === lut.length - 1) {
      coarse.push(lut[i]);
      lastS = lut[i].s;
    }
  }

  const nodeSamples = placeWaypointsByArcLength(lut, pieces, physics, compact);

  // Hard constraint 1: Canvas margins & full-width sweep
  const minAllowedPct = compact ? 14 : 12;
  const maxAllowedPct = compact ? 86 : 88;
  const nodeXPcts = nodeSamples.map((n) => (n.x / width) * 100);
  const minNodePct = Math.min(...nodeXPcts);
  const maxNodePct = Math.max(...nodeXPcts);
  const reachLeftLimit = compact ? 24 : 22;
  const reachRightLimit = compact ? 76 : 78;

  let valid =
    maxCurvature <= physics.kappaMax + 1e-6 &&
    minXPct >= minAllowedPct &&
    maxXPct <= maxAllowedPct &&
    minNodePct <= reachLeftLimit &&
    maxNodePct >= reachRightLimit;

  // Hard constraint 2: Zero self-intersections
  if (valid && hasPolylineSelfIntersection(coarse, 4)) {
    valid = false;
  }

  // Hard constraint 3: Minimum non-adjacent loop-to-loop clearance
  const minArcGap = 2.5 * physics.minBendRadius;
  const loopClearance = valid ? minNonAdjacentSplineClearance(coarse, minArcGap) : 0;
  if (valid && loopClearance < physics.minLoopClearance) {
    valid = false;
  }

  // Hard constraint 4: Minimum Euclidean clearance between all 39 lesson nodes
  let minNodePairDist = Infinity;
  if (valid) {
    for (let i = 0; i < nodeSamples.length; i++) {
      for (let j = i + 1; j < nodeSamples.length; j++) {
        const d = dist(nodeSamples[i], nodeSamples[j]);
        if (d < minNodePairDist) minNodePairDist = d;
      }
    }
    if (minNodePairDist < physics.minNodeClearance) {
      valid = false;
    }
  }

  // Hard constraint 5: Comfortable downward vertical drop across every Stage 2..7
  // boundary so stage markers always sit cleanly below Stage k's last lesson and
  // above Stage k+1's first lesson with generous clearance from the trail curve.
  if (valid) {
    const minStageDrop = compact ? 80 : 52;
    for (let sIdx = 1; sIdx < KOCH_STAGES.length; sIdx++) {
      const stage = KOCH_STAGES[sIdx];
      const prevNode = nodeSamples[stage.startStep - 2];
      const nextNode = nodeSamples[stage.startStep - 1];
      if (nextNode.y - prevNode.y < minStageDrop) {
        valid = false;
        break;
      }
    }
  }

  // Comfort scoring (higher is better):
  // 1. Low integrated curvature jerk sum((dKappa)^2)
  let jerkSqSum = 0;
  for (let i = 1; i < points.length; i++) {
    const dk = points[i].kappa - points[i - 1].kappa;
    jerkSqSum += dk * dk;
  }
  const normalizedJerk = jerkSqSum / (points.length * physics.kappaMax * physics.kappaMax);

  // 2. Inflection & bend-radius variety (penalize monotonous periodicity and frantic wiggles)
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

  let varietyScore: number;
  if (lobeLengths.length >= 6) {
    const meanLen = lobeLengths.reduce((a, b) => a + b, 0) / lobeLengths.length;
    const stdLen = Math.sqrt(
      lobeLengths.reduce((acc, v) => acc + (v - meanLen) * (v - meanLen), 0) / lobeLengths.length
    );
    const cvLen = stdLen / Math.max(1, meanLen);

    const meanPeak =
      lobePeakCurvatures.reduce((a, b) => a + b, 0) / Math.max(1, lobePeakCurvatures.length);
    const stdPeak = Math.sqrt(
      lobePeakCurvatures.reduce((acc, v) => acc + (v - meanPeak) * (v - meanPeak), 0) /
        Math.max(1, lobePeakCurvatures.length)
    );
    const cvPeak = stdPeak / Math.max(1e-5, meanPeak);

    // Ideal half-meander length: ~320-520px desktop, ~250-420px mobile
    const idealLen = compact ? 330 : 440;
    const lenPenalty = Math.abs(meanLen - idealLen) / idealLen;
    // Reward organic variety (cv in 0.22..0.65) and penalize metronomic periodicity (cv < 0.14)
    const periodVariety = clamp(cvLen, 0, 0.65) * 1.4 + clamp(cvPeak, 0, 0.55) * 0.9;
    varietyScore = periodVariety - lenPenalty * 1.1;
    if (cvLen < 0.14) varietyScore -= 1.2;
    if (lobeLengths.length > (compact ? 26 : 24)) varietyScore -= 0.8;
  } else {
    varietyScore = -2.0;
  }

  // 3. Balanced left-to-right canvas coverage across all 7 Koch stages
  const meanXPct = meanXPctSum / Math.max(1, lut.length);
  const centerBiasPenalty = Math.abs(meanXPct - 50) * 0.06;

  let stageBalanceScore = 0;
  for (const stage of KOCH_STAGES) {
    const stageNodes = nodeSamples.slice(stage.startStep - 1, stage.endStep);
    const xs = stageNodes.map((n) => (n.x / width) * 100);
    const stageSpan = Math.max(...xs) - Math.min(...xs);
    stageBalanceScore += clamp(stageSpan / 45, 0, 1.1) * 0.22;
  }

  // 4. Gentle reward for roomy loop clearance and node clearance above hard minimums
  const clearanceBonus =
    clamp((loopClearance - physics.minLoopClearance) / 80, 0, 0.6) +
    clamp((minNodePairDist - physics.minNodeClearance) / 40, 0, 0.4);

  // 5. Mild early-stage (Stages 1–2 / Lessons 1–11) anti-straightness & cursive sweep term
  //    so Default Seed 0 and rerolled seeds open with a fluid S-sweep on desktop & mobile
  //    rather than a straight diagonal or vertical right-edge drop.
  const earlyEndS = nodeSamples[10]?.s ?? physics.targetArcLength * 0.28;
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
    if (sign !== 0) {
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
  }
  const earlyRmsNorm =
    Math.sqrt(earlyKappaSqSum / Math.max(1, earlyPtCount)) / Math.max(1e-6, physics.kappaMax);
  const straightLimit = compact ? 130 : 155;
  const earlyStraightPenalty =
    Math.max(0, maxEarlyStraightRun - straightLimit) / 75 + Math.max(0, 0.36 - earlyRmsNorm) * 4.8;

  // Penalize any 4-lesson opening stretch that travels nearly straight diagonally or
  // hugs one lateral edge vertically across Lessons 1–10.
  let earlyRunPenalty = 0;
  const minLateralRun4 = width * (compact ? 0.16 : 0.14);
  for (let i = 0; i <= 6; i++) {
    const slice = nodeSamples.slice(i, i + 4);
    const xs = slice.map((n) => n.x);
    const xSpan4 = Math.max(...xs) - Math.min(...xs);
    let totalTurn = 0;
    for (let k = 0; k < 3; k++) {
      const a0 = Math.atan2(slice[k].tx, slice[k].ty);
      const a1 = Math.atan2(slice[k + 1].tx, slice[k + 1].ty);
      totalTurn += Math.abs(a1 - a0);
    }
    if (xSpan4 < minLateralRun4) {
      earlyRunPenalty += ((minLateralRun4 - xSpan4) / minLateralRun4) * 3.0;
    }
    if (totalTurn < 0.62) {
      earlyRunPenalty += (0.62 - totalTurn) * 3.6;
    }
  }

  const earlyNodes = nodeSamples.slice(0, 11);
  const earlyXPcts = earlyNodes.map((n) => (n.x / width) * 100);
  const earlyLateralSpan = Math.max(...earlyXPcts) - Math.min(...earlyXPcts);
  const earlySweepBonus =
    clamp(earlyLateralSpan / (compact ? 50 : 54), 0, 1.15) * 0.95 +
    (earlyInflections >= 1 ? 0.6 : -0.8) +
    (earlyInflections >= 2 ? 0.4 : 0);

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

  for (let attempt = 0; attempt < maxPrimaryAttempts; attempt++) {
    const candidateSeed = mixSeed(seed, attempt);
    const cand = evaluateCandidate(width, compact, physics, candidateSeed, seed);
    if (cand.valid) {
      if (!bestValid || cand.comfortScore > bestValid.comfortScore) {
        bestValid = cand;
      }
    } else if (!bestFallback || cand.comfortScore > bestFallback.comfortScore) {
      bestFallback = cand;
    }
  }

  // Rare fallback scan if all 16 primary attempts tripped a tight constraint
  if (!bestValid) {
    for (let attempt = maxPrimaryAttempts; attempt < 64; attempt++) {
      const candidateSeed = mixSeed(seed, attempt);
      const cand = evaluateCandidate(width, compact, physics, candidateSeed, seed);
      if (cand.valid) {
        bestValid = cand;
        break;
      }
      if (!bestFallback || cand.comfortScore > bestFallback.comfortScore) {
        bestFallback = cand;
      }
    }
  }

  return bestValid ?? bestFallback!;
}

/**
 * Extracts unoccupied hill crests, valley basins, and outer switchback spurs
 * from the finished G2 route spline so Marching Squares contours wrap naturally
 * around every generated route's real bends and sweeps.
 */
function extractSplineTerrainFeatures(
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
      features.push({
        x: curr.x,
        y: curr.y + 18,
        kind: 'crest',
        strength: 0.95
      });
      continue;
    }

    // Unoccupied outer curvature peak (sweeping switchback spur)
    const isLocalCurvaturePeak =
      absK >= physics.kappaMax * 0.45 &&
      absK >= Math.abs(lut[i - 2].kappa) &&
      absK >= Math.abs(lut[i + 2].kappa);

    if (isLocalCurvaturePeak && !nearNode(curr.x, curr.y, 26) && !nearFeature(curr.x, curr.y, 85)) {
      // Push terrain hill slightly inside the concave bend center
      const turnSign = Math.sign(curr.kappa) || 1;
      const pushX = curr.nx * turnSign * 26;
      const pushY = curr.ny * turnSign * 14;
      features.push({
        x: curr.x + pushX,
        y: curr.y + pushY,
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
      features.push({
        x: curr.x,
        y: curr.y,
        kind: 'valley',
        strength: 0.72
      });
    }
  }

  return features;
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
  const dy = py < rect.top ? rect.top - py : py > rect.bottom ? rect.bottom - py : 0;
  return Math.hypot(dx, dy);
}

interface StageMidpointHint {
  prevIdx: number;
  nextIdx: number;
  midPt: SplineSample;
}

const LABEL_ANCHORS: readonly TrailLabelAnchor[] = [
  'right',
  'left',
  'top-right',
  'bottom-right',
  'top-left',
  'bottom-left'
];

interface LabelPlacementResult {
  anchor: TrailLabelAnchor;
  side: TrailLabelSide;
  dxPx: number;
  dyPx: number;
  maxPx: number;
  rect: LabelRect;
}

/**
 * Chooses the cleanest of 6 cartographic label anchors (`right`, `left`,
 * `top-right`, `bottom-right`, `top-left`, `bottom-left`) using deterministic
 * bounding-box collision checks against viewport edges, neighboring waypoint
 * circles, placed labels, and the sampled trail polyline itself.
 */
function chooseCollisionFreeLabel(
  nodeIdx: number,
  nodeSamples: readonly SplineSample[],
  nodeRadii: readonly number[],
  polyline: readonly SplineSample[],
  placedLabels: readonly LabelRect[],
  stageMidpoints: readonly StageMidpointHint[],
  width: number,
  totalHeight: number,
  compact: boolean
): LabelPlacementResult {
  const sample = nodeSamples[nodeIdx];
  const x = sample.x;
  const y = sample.y;
  // Reserve clearance for expanded active/selected discs (50px compact / 56px desktop)
  // so labels never touch the active circle or >= 44px touch target.
  const hitR = Math.max(compact ? 25 : 28, nodeRadii[nodeIdx]);
  const gapH = compact ? 9 : 12;
  const gapV = compact ? 6 : 7;
  const edgePad = compact ? 6 : 12;

  // Conservative text-box estimate covering "Lesson 12 · Current" / "Next unlock" / "Mastered"
  const estW = compact ? 96 : 128;
  const estH = compact ? 32 : 36;

  // Outward bend normal from analytical signed curvature
  const turnSign = Math.abs(sample.kappa) > 1e-4 ? Math.sign(sample.kappa) : 0;
  const outUx = turnSign !== 0 ? -sample.nx * turnSign : x < width * 0.5 ? 1 : -1;
  const outUy = turnSign !== 0 ? -sample.ny * turnSign : 0;

  let best: LabelPlacementResult | null = null;
  let bestScore = Infinity;

  for (const anchor of LABEL_ANCHORS) {
    const isRight = anchor === 'right' || anchor === 'top-right' || anchor === 'bottom-right';
    const side: TrailLabelSide = isRight ? 'right' : 'left';
    const isHorizontal = anchor === 'right' || anchor === 'left';
    const isTop = anchor === 'top-right' || anchor === 'top-left';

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

      let score = variantPenalty;

      // 1. Canvas edge clipping & narrow-wrap penalty (hard guard: never clip off-canvas
      //    and prefer roomier sides so "Lesson 12 · S" stays cleanly on one line)
      if (left < edgePad) score += 25000 + (edgePad - left) * 200;
      if (right > width - edgePad) score += 25000 + (right - (width - edgePad)) * 200;
      if (top < 46) score += 12000 + (46 - top) * 100;
      if (bottom > totalHeight - 14) score += 12000 + (bottom - (totalHeight - 14)) * 100;
      if (availW < estW) score += (estW - availW) * 18;
      if (availW < (compact ? 114 : 132)) score += 1400;
      if (availW < 78) score += 18000;

      // 2. Trail polyline slash check: prevent the route spline from cutting across text
      let minSplineDist = Infinity;
      for (let k = 0; k < polyline.length; k++) {
        const pt = polyline[k];
        if (Math.hypot(pt.x - x, pt.y - y) < hitR + 3) continue;
        if (pt.y < top - 20 || pt.y > bottom + 20) continue;
        const d = pointRectDist(pt.x, pt.y, rect);
        if (d < minSplineDist) minSplineDist = d;
        if (d < 4) {
          score += 4200;
        } else if (d < 12) {
          score += (12 - d) * 125;
        }
      }
      if (minSplineDist < 16) {
        score += (16 - minSplineDist) * 14;
      }

      // 3. Neighboring waypoint circle collision check (strict hard guard)
      for (let j = 0; j < nodeSamples.length; j++) {
        if (j === nodeIdx) continue;
        const other = nodeSamples[j];
        const otherR = Math.max(compact ? 25 : 28, nodeRadii[j]);
        if (Math.abs(other.y - (top + bottom) * 0.5) > estH + otherR + 18) continue;
        const d = pointRectDist(other.x, other.y, rect);
        if (d < otherR + 8) {
          score += 9500 + (otherR + 8 - d) * 140;
        } else if (d < otherR + 16) {
          score += (otherR + 16 - d) * 24;
        }
      }

      // 4. Placed label collision check
      for (let j = 0; j < placedLabels.length; j++) {
        if (j === nodeIdx) continue;
        const otherRect = placedLabels[j];
        if (!otherRect) continue;
        if (rectsOverlap(rect, otherRect, 14)) {
          score += 5200;
        } else if (rectsOverlap(rect, otherRect, 24)) {
          score += 440;
        }
      }

      // 4b. Leave breathing room around Stage 2..7 arc-length transition pockets
      //     (and Stage 1 header above Lesson 1) so stage markers never get crowded
      //     by adjacent lesson labels on narrow mobile or desktop switchbacks.
      if (nodeIdx === 0 && top < (compact ? 48 : 60)) {
        score += 2200 + ((compact ? 48 : 60) - top) * 80;
      }
      for (let mIdx = 0; mIdx < stageMidpoints.length; mIdx++) {
        const hint = stageMidpoints[mIdx];
        const isAdjacentToStage = hint.prevIdx === nodeIdx || hint.nextIdx === nodeIdx;
        if (!isAdjacentToStage && Math.abs(hint.midPt.y - (top + bottom) * 0.5) > 80) continue;
        const dMid = pointRectDist(hint.midPt.x, hint.midPt.y, rect);
        const pocketR = compact ? 34 : 38;
        if (dMid < pocketR) {
          score +=
            (isAdjacentToStage ? 3000 : 1200) + (pocketR - dMid) * (isAdjacentToStage ? 105 : 45);
        }
        if (isAdjacentToStage) {
          const prevY = nodeSamples[hint.prevIdx].y;
          const nextY = nodeSamples[hint.nextIdx].y;
          const bandTop = Math.min(prevY, nextY);
          const bandBot = Math.max(prevY, nextY);
          // Keep Stage k's last lesson label out of the bottom transition gap and
          // Stage k+1's first lesson label out of the top transition gap so the
          // stage marker sits cleanly in vertical order between them.
          const labelMidY = (top + bottom) * 0.5;
          if (hint.prevIdx === nodeIdx && !isHorizontal && !isTop) {
            score += 20000;
          } else if (hint.nextIdx === nodeIdx && !isHorizontal && isTop) {
            score += 20000;
          } else if (!isHorizontal && labelMidY > bandTop + 2 && labelMidY < bandBot - 2) {
            score += 4800;
          }
        }
      }

      // 5. Cartographic aesthetic tie-breakers
      const cx = (left + right) * 0.5 - x;
      const cy = (top + bottom) * 0.5 - y;
      const cLen = Math.hypot(cx, cy) || 1;
      const dirX = cx / cLen;
      const dirY = cy / cLen;

      const perpToTrail = Math.abs(dirX * sample.nx + dirY * sample.ny);
      score -= perpToTrail * 24;

      const outwardAlign = dirX * outUx + dirY * outUy;
      score -= outwardAlign * 14;

      const openSideRight = x < width * 0.5;
      if (isRight === openSideRight) score -= 10;

      if (isHorizontal && Math.abs(sample.ty) > 0.62) {
        score -= 12;
      }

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

/**
 * Anchors Stage 2..7 boundary markers strictly at the exact arc-length midpoint
 * between the last lesson of Stage k and the first lesson of Stage k+1, offset
 * cleanly off the trail curve into open space so the route line never slices
 * through the stage text and the marker never drifts beside or above Stage k.
 */
function placeStageDividers(
  nodes: readonly TrailNodeLayout[],
  lut: readonly SplineSample[],
  pieces: readonly CubicPiece[],
  collisionPolyline: readonly SplineSample[],
  width: number,
  totalHeight: number,
  compact: boolean
): TrailStageDivider[] {
  const estHalfW = compact ? Math.min(76, Math.floor(width * 0.24)) : 94;
  const safeMargin = compact ? estHalfW + 6 : 104;
  const estHalfH = compact ? 13 : 15;

  const makeDividerRect = (cx: number, cy: number): LabelRect => ({
    left: cx - estHalfW,
    right: cx + estHalfW,
    top: cy - estHalfH,
    bottom: cy + estHalfH
  });

  const dividers: TrailStageDivider[] = [];

  // Stage 1 sits cleanly above Lesson 1 near the trailhead, clear of Lesson 1's label
  const firstNode = nodes[0];
  let firstX = Math.round(clamp(firstNode.x, safeMargin, width - safeMargin));
  const firstY = compact ? 22 : 34;
  let firstBestScore = Infinity;
  for (const candX of [
    firstNode.x,
    width * 0.5,
    safeMargin,
    width - safeMargin,
    firstNode.x - 60,
    firstNode.x + 60
  ]) {
    const cx = Math.round(clamp(candX, safeMargin, width - safeMargin));
    const r = makeDividerRect(cx, firstY);
    let score = Math.abs(cx - clamp(firstNode.x, safeMargin, width - safeMargin)) * 0.5;
    for (let i = 0; i < Math.min(4, nodes.length); i++) {
      const gap = rectGap(r, nodes[i].labelRect);
      if (gap <= 0) score += 60000;
      else if (gap < 12) score += 16000 + (12 - gap) * 1000;
      const dNode = pointRectDist(nodes[i].x, nodes[i].y, r);
      const nodeR = Math.max(compact ? 25 : 28, nodes[i].diameter / 2);
      if (dNode < nodeR + 12) score += 8000 + (nodeR + 12 - dNode) * 120;
    }
    if (score < firstBestScore) {
      firstBestScore = score;
      firstX = cx;
    }
  }

  dividers.push({
    stage: KOCH_STAGES[0],
    x: firstX,
    y: firstY,
    arcLength: 0,
    anchorX: firstNode.x,
    anchorY: firstNode.y,
    labelRect: makeDividerRect(firstX, firstY),
    isFirst: true
  });

  // Helper to find nearest arc-length sample on the trail for a candidate position
  const nearestArcLength = (cx: number, cy: number, minS: number, maxS: number): number => {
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
  };

  const minSplineClear = compact ? 9 : 12;
  const xSpan = Math.max(0, width - 2 * safeMargin);
  const xStep = compact ? 8 : 16;

  for (let sIdx = 1; sIdx < KOCH_STAGES.length; sIdx++) {
    const stage = KOCH_STAGES[sIdx];
    const prevNode = nodes[stage.startStep - 2];
    const nextNode = nodes[stage.startStep - 1];
    if (!prevNode || !nextNode) continue;

    // Exact arc-length midpoint between last lesson of Stage k and first of Stage k+1
    const spanS = nextNode.arcLength - prevNode.arcLength;
    const midS = prevNode.arcLength + spanS * 0.5;
    const midPt = sampleLutAtLength(lut, pieces, midS);

    const minPairY = Math.min(prevNode.y, nextNode.y);
    const maxPairY = Math.max(prevNode.y, nextNode.y);
    const verticalSpan = maxPairY - minPairY;
    const prevLabelMidY = (prevNode.labelRect.top + prevNode.labelRect.bottom) * 0.5;
    const nextLabelMidY = (nextNode.labelRect.top + nextNode.labelRect.bottom) * 0.5;
    // Keep every Stage 2..7 marker unmistakably below Stage k's last lesson
    // and unmistakably above Stage k+1's first lesson (never horizontally level).
    const verticalPad = verticalSpan >= 72 ? 20 : verticalSpan >= 52 ? 12 : 4;
    const orderFloorY = Math.max(minPairY + verticalPad, prevLabelMidY + verticalPad);
    const orderCeilY = Math.min(maxPairY - verticalPad, nextLabelMidY - verticalPad);
    const idealY =
      orderFloorY <= orderCeilY
        ? clamp(midPt.y, orderFloorY, orderCeilY)
        : (minPairY + maxPairY) * 0.5;

    let bestX = Math.round(clamp(midPt.x, safeMargin, width - safeMargin));
    let bestY = Math.round(idealY);
    let bestScore = Infinity;

    const candidates: Array<{ cx: number; cy: number; baseCost: number }> = [];

    // 1) Normal off-curve pockets anchored around the exact midpoint
    for (const frac of [0.5, 0.42, 0.58, 0.35, 0.65]) {
      const pt =
        frac === 0.5 ? midPt : sampleLutAtLength(lut, pieces, prevNode.arcLength + spanS * frac);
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

    // 2) Dense 2D corridor sweep across the strictly ordered vertical band between
    //    Stage k's last lesson and Stage k+1's first lesson so every seed finds a
    //    collision-free, spline-clear pocket.
    const bandYLo = Math.max(52, verticalSpan >= 36 ? minPairY + 4 : midPt.y - 36);
    const bandYHi = Math.min(totalHeight - 24, verticalSpan >= 36 ? maxPairY - 4 : midPt.y + 36);
    const yStep = 3;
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

    for (let cy = bandYLo; cy <= bandYHi + 0.5; cy += yStep) {
      const clampedY = clamp(cy, bandYLo, bandYHi);
      const yCost = Math.abs(clampedY - idealY) * 1.1;
      for (let xi = 0; xi < xs.length; xi++) {
        const cx = xs[xi];
        candidates.push({
          cx,
          cy: clampedY,
          baseCost: Math.abs(cx - midPt.x) * 0.25 + yCost + 4
        });
      }
    }

    for (const cand of candidates) {
      const cx = cand.cx;
      const cy = clamp(cand.cy, 52, totalHeight - 24);
      const rect = makeDividerRect(cx, cy);

      let score = cand.baseCost;

      // Prefer staying visually tethered near the transition arc between prevNode and nextNode
      const nearestS = nearestArcLength(cx, cy, prevNode.arcLength, nextNode.arcLength);
      if (nearestS <= prevNode.arcLength + 4 || nearestS >= nextNode.arcLength - 4) {
        score += 1800;
      } else {
        const relOffset = Math.abs(nearestS - midS) / Math.max(1, spanS * 0.5);
        score += relOffset * 70;
      }

      // Hard guard 1: Strict vertical ordering — never render above or level with Stage k's
      // last lesson or its label midpoint, and never below or level with Stage k+1's first lesson.
      if (verticalSpan >= 36) {
        if (cy < minPairY + 6) score += 300000 + (minPairY + 6 - cy) * 1400;
        if (cy > maxPairY - 6) score += 300000 + (cy - (maxPairY - 6)) * 1400;
        if (cy < prevLabelMidY + 6) score += 280000 + (prevLabelMidY + 6 - cy) * 1200;
        if (cy > nextLabelMidY - 6) score += 280000 + (cy - (nextLabelMidY - 6)) * 1200;
        if (cy < minPairY + verticalPad) score += 60000 + (minPairY + verticalPad - cy) * 600;
        if (cy > maxPairY - verticalPad) score += 60000 + (cy - (maxPairY - verticalPad)) * 600;
        if (cy < prevLabelMidY + verticalPad)
          score += 55000 + (prevLabelMidY + verticalPad - cy) * 500;
        if (cy > nextLabelMidY - verticalPad)
          score += 55000 + (cy - (nextLabelMidY - verticalPad)) * 500;
        // Prefer full vertical separation from prevNode's label bottom & nextNode's label top
        if (rect.top < prevNode.labelRect.bottom + 2) {
          score += 2400 + (prevNode.labelRect.bottom + 2 - rect.top) * 110;
        }
        if (rect.bottom > nextNode.labelRect.top - 2) {
          score += 2400 + (rect.bottom - (nextNode.labelRect.top - 2)) * 110;
        }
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

      // Hard guard 3: Avoid all 39 node circles AND all placed lesson label bounding boxes
      for (const n of nodes) {
        if (Math.abs(n.y - cy) > 150) continue;
        const nodeR = Math.max(compact ? 25 : 28, n.diameter / 2);
        const dNode = pointRectDist(n.x, n.y, rect);
        if (dNode < nodeR + 8) {
          score += 220000 + (nodeR + 8 - dNode) * 2400;
        } else if (dNode < nodeR + 16) {
          score += (nodeR + 16 - dNode) * 160;
        }

        const labelGap = rectGap(rect, n.labelRect);
        if (labelGap <= 0) {
          score += 260000;
        } else if (labelGap < 8) {
          score += 110000 + (8 - labelGap) * 3200;
        } else if (labelGap < 16) {
          score += (16 - labelGap) * 200;
        }
      }

      // Avoid overlapping previously placed stage dividers
      for (const prevDiv of dividers) {
        const divGap = rectGap(rect, prevDiv.labelRect);
        if (divGap <= 0) {
          score += 140000;
        } else if (divGap < 12) {
          score += 20000 + (12 - divGap) * 600;
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestX = Math.round(cx);
        bestY = Math.round(cy);
      }
    }

    dividers.push({
      stage,
      x: bestX,
      y: bestY,
      arcLength: midS,
      anchorX: midPt.x,
      anchorY: midPt.y,
      labelRect: makeDividerRect(bestX, bestY),
      isFirst: false
    });
  }

  return dividers;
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

  const nodeRadii = LESSONS.map(
    (_, idx) => nodeDiameterForTier(KOCH_TERRAIN[idx].tier, compact) / 2
  );

  let maxSplineY = 0;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].y > maxSplineY) maxSplineY = lut[i].y;
  }
  const totalHeight = Math.ceil(maxSplineY + bottomPad);

  // Downsample LUT to ~7px spacing for deterministic collision checks & tests
  const collisionPolyline: SplineSample[] = [];
  let lastKeepS = -999;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].s - lastKeepS >= 7 || i === lut.length - 1) {
      collisionPolyline.push(lut[i]);
      lastKeepS = lut[i].s;
    }
  }

  // Precompute exact Stage 2..7 transition midpoints so lesson labels gently avoid
  // sitting directly inside a stage boundary pocket.
  const stageMidpoints: StageMidpointHint[] = [];
  for (let sIdx = 1; sIdx < KOCH_STAGES.length; sIdx++) {
    const stage = KOCH_STAGES[sIdx];
    const prevIdx = stage.startStep - 2;
    const nextIdx = stage.startStep - 1;
    const prevSample = nodeSamples[prevIdx];
    const nextSample = nodeSamples[nextIdx];
    if (!prevSample || !nextSample) continue;
    const midS = (prevSample.s + nextSample.s) * 0.5;
    stageMidpoints.push({
      prevIdx,
      nextIdx,
      midPt: sampleLutAtLength(lut, pieces, midS)
    });
  }

  // Step B: Collision-free 6-anchor cartographic label placement (with mutual relaxation)
  const labelResults: LabelPlacementResult[] = [];
  const placedLabels: LabelRect[] = [];

  for (let idx = 0; idx < LESSONS.length; idx++) {
    const label = chooseCollisionFreeLabel(
      idx,
      nodeSamples,
      nodeRadii,
      collisionPolyline,
      placedLabels,
      stageMidpoints,
      width,
      totalHeight,
      compact
    );
    labelResults.push(label);
    placedLabels.push(label.rect);
  }

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (let idx = 0; idx < LESSONS.length; idx++) {
      const refined = chooseCollisionFreeLabel(
        idx,
        nodeSamples,
        nodeRadii,
        collisionPolyline,
        placedLabels,
        stageMidpoints,
        width,
        totalHeight,
        compact
      );
      if (
        refined.anchor !== labelResults[idx].anchor ||
        refined.dxPx !== labelResults[idx].dxPx ||
        refined.dyPx !== labelResults[idx].dyPx
      ) {
        labelResults[idx] = refined;
        placedLabels[idx] = refined.rect;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const nodes: TrailNodeLayout[] = [];
  for (let idx = 0; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const stage = stageForStep(step);
    const terrain = KOCH_TERRAIN[idx];
    const sample = nodeSamples[idx];
    const prevSample = idx > 0 ? nodeSamples[idx - 1] : null;
    const diameter = nodeDiameterForTier(terrain.tier, compact);
    const label = labelResults[idx];

    const xPct = Math.round((sample.x / width) * 100 * 100) / 100;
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
      x: sample.x,
      y: sample.y,
      arcLength: sample.s,
      incomingArcLength: prevSample ? sample.s - prevSample.s : 0,
      tx: sample.tx,
      ty: sample.ty,
      labelAnchor: label.anchor,
      labelSide: label.side,
      labelDxPx: label.dxPx,
      labelDyPx: label.dyPx,
      labelOffsetPx: compact ? 9 : 12,
      labelMaxPx: label.maxPx,
      labelRect: label.rect
    });
  }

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
    lut,
    pieces,
    collisionPolyline,
    width,
    totalHeight,
    compact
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
