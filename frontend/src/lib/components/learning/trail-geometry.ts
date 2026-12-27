/**
 * Deterministic, zero-dependency, SSR-safe cartographic trail generator for the
 * Learn map.
 *
 * Architecture (Trail First -> Arc-Length Waypoints Second):
 * 1. Generate a continuous, free-flowing route spline across the map canvas
 *    (~135–155 organically varied anchors smoothed with C1 centripetal
 *    Catmull-Rom -> cubic Bézier curves) completely decoupled from the 39
 *    lesson count. Explicitly allows non-monotonic Y bends (valley dips
 *    climbing back up over unoccupied hill crests, arched lateral traverses,
 *    and empty switchbacks) while guaranteeing zero self-intersection.
 * 2. Dense-sample the completed spline into an arc-length lookup table and
 *    place all 39 Koch lessons strictly by variable arc length driven by
 *    `koch-terrain.ts` (short stretches for breathers, long winding stretches
 *    across unoccupied bends/hills for ridges), followed by a deterministic
 *    Euclidean clearance pass.
 * 3. Split the finished spline at exact arc-length parameters via de Casteljau
 *    subdivision so completed, frontier, and locked segments follow the exact
 *    unbroken route without faceting or kinks.
 * 4. Place each lesson's label at the cleanest of 6 cartographic anchors
 *    (`right`, `left`, `top-right`, `bottom-right`, `top-left`, `bottom-left`)
 *    checked against canvas edges, neighboring circles, placed labels, and the
 *    trail polyline itself so the route line never slashes through label text.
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

export interface TrailLayout {
  width: number;
  totalHeight: number;
  nodeSize: number;
  totalArcLength: number;
  anchorCount: number;
  nodes: TrailNodeLayout[];
  dividers: TrailStageDivider[];
  segments: TrailSegment[];
  /** Dense sampled polyline of the entire finished route for collision checks & tests. */
  splineSamples: SplineSample[];
  /** Unoccupied hill crests, valley floors, and switchback spurs extracted from the spline. */
  terrainFeatures: SplineTerrainFeature[];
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

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

interface BandPoint {
  /** Normalized horizontal position in [0, 1], mapped into [xMinPct, xMaxPct]. */
  u: number;
  /** Vertical fraction within the band (may dip below 0 or climb back up). */
  v: number;
}

type BandKind =
  | 'sketch-opening'
  | 'cove-traverse-loop'
  | 'valley-crest-right'
  | 'valley-crest-left'
  | 'open-valley-meander'
  | 'ridge-switchback-east'
  | 'ridge-switchback-west'
  | 'high-pass-finish';

interface BandSpec {
  kind: BandKind;
  heightDesktop: number;
  heightCompact: number;
}

/**
 * 16 varied, non-repeating cartographic bands spanning the entire course.
 * Completely decoupled from the 39 lesson count (~145 anchors total) so many
 * valleys, hill crests, and switchbacks naturally remain unoccupied between
 * arc-length-placed lessons.
 */
const BAND_SEQUENCE: readonly BandSpec[] = [
  // Stage 1 feel: directly inspired by New Note.png (deep valley dip -> upward
  // climb -> high unoccupied hill crest -> right turn -> arched traverse -> empty left bend)
  { kind: 'sketch-opening', heightDesktop: 470, heightCompact: 335 },
  { kind: 'cove-traverse-loop', heightDesktop: 390, heightCompact: 315 },
  { kind: 'valley-crest-right', heightDesktop: 310, heightCompact: 255 },
  { kind: 'ridge-switchback-west', heightDesktop: 365, heightCompact: 295 },
  { kind: 'valley-crest-left', heightDesktop: 320, heightCompact: 265 },
  // Open breather valley around Stage 3 (N / E)
  { kind: 'open-valley-meander', heightDesktop: 265, heightCompact: 220 },
  { kind: 'ridge-switchback-east', heightDesktop: 375, heightCompact: 300 },
  { kind: 'valley-crest-left', heightDesktop: 325, heightCompact: 265 },
  { kind: 'cove-traverse-loop', heightDesktop: 360, heightCompact: 295 },
  { kind: 'valley-crest-right', heightDesktop: 315, heightCompact: 260 },
  { kind: 'ridge-switchback-west', heightDesktop: 380, heightCompact: 305 },
  { kind: 'open-valley-meander', heightDesktop: 255, heightCompact: 215 },
  { kind: 'ridge-switchback-east', heightDesktop: 370, heightCompact: 300 },
  { kind: 'valley-crest-left', heightDesktop: 325, heightCompact: 265 },
  { kind: 'ridge-switchback-west', heightDesktop: 365, heightCompact: 295 },
  { kind: 'high-pass-finish', heightDesktop: 310, heightCompact: 255 }
];

function templatePointsForBand(
  kind: BandKind,
  entryU: number,
  rand: () => number,
  bandIndex: number,
  compact: boolean
): BandPoint[] {
  // Subtle organic jitter per band so no two bands share an identical silhouette
  // while keeping vertical envelopes strictly separated (zero self-intersection).
  const jx = (scale: number) => (rand() - 0.5) * scale;
  const jy = (scale: number) => (rand() - 0.5) * scale;
  const clampU = (u: number) => clamp(u, 0.01, 0.99);

  switch (kind) {
    case 'sketch-opening':
      // Exact structural spirit of New Note.png:
      // upper-left start -> deep valley dip -> climb up-right -> high unoccupied
      // hilltop -> right flank turn -> slightly arched traverse -> sharp empty left bend.
      if (compact) {
        return [
          { u: 0.06, v: 0.0 },
          { u: 0.16, v: -0.04 },
          { u: 0.22, v: 0.14 },
          { u: 0.27, v: 0.34 },
          { u: 0.4, v: 0.32 },
          { u: 0.54, v: 0.15 },
          { u: 0.67, v: -0.04 },
          { u: 0.82, v: -0.05 },
          { u: 0.92, v: 0.14 },
          { u: 0.88, v: 0.34 },
          { u: 0.97, v: 0.52 },
          { u: 0.86, v: 0.74 },
          { u: 0.64, v: 0.72 },
          { u: 0.42, v: 0.68 },
          { u: 0.2, v: 0.74 },
          { u: 0.03, v: 0.88 },
          { u: 0.18, v: 1.0 }
        ];
      }
      return [
        { u: 0.06, v: 0.0 },
        { u: 0.14, v: -0.05 },
        { u: 0.21, v: 0.16 },
        { u: 0.27, v: 0.43 },
        { u: 0.39, v: 0.4 },
        { u: 0.52, v: 0.2 },
        { u: 0.64, v: -0.04 },
        { u: 0.77, v: -0.07 },
        { u: 0.85, v: 0.14 },
        { u: 0.82, v: 0.34 },
        { u: 0.96, v: 0.52 },
        { u: 0.86, v: 0.75 },
        { u: 0.65, v: 0.73 },
        { u: 0.43, v: 0.69 },
        { u: 0.21, v: 0.74 },
        { u: 0.03, v: 0.88 },
        { u: 0.18, v: 1.0 }
      ];

    case 'cove-traverse-loop': {
      // Lower half of New Note.png: small left cove/dimple -> wide arched rightward
      // sweep -> broad unoccupied right-side loop -> sweeping return left.
      const leftSide = entryU < 0.5;
      const pts: BandPoint[] = [
        { u: clampU(0.32 + jx(0.06)), v: 0.12 + jy(0.03) },
        { u: clampU(0.2 + jx(0.05)), v: 0.28 + jy(0.03) },
        { u: clampU(0.4 + jx(0.06)), v: 0.35 + jy(0.03) },
        { u: clampU(0.65 + jx(0.06)), v: 0.3 + jy(0.03) },
        { u: clampU(0.87 + jx(0.05)), v: 0.37 + jy(0.03) },
        { u: clampU(0.98 - rand() * 0.05), v: 0.53 + jy(0.03) },
        { u: clampU(0.82 + jx(0.06)), v: 0.68 + jy(0.03) },
        { u: clampU(0.55 + jx(0.07)), v: 0.64 + jy(0.03) },
        { u: clampU(0.28 + jx(0.06)), v: 0.74 + jy(0.03) },
        { u: clampU(0.14 + jx(0.06)), v: 0.89 + jy(0.02) },
        { u: clampU(0.25 + jx(0.06)), v: 1.0 }
      ];
      return leftSide ? pts : pts.map((p) => ({ u: 1 - p.u, v: p.v }));
    }

    case 'valley-crest-right': {
      // Sweeps into a left-center valley, climbs UP over an unoccupied right hill
      // crest (strong dy < 0), then drops around an eastern flank.
      const drop = (compact ? 0.36 : 0.44) + rand() * 0.06;
      const crest = (compact ? 0.13 : 0.09) + rand() * 0.04;
      return [
        { u: clampU(Math.min(entryU + 0.08, 0.32)), v: 0.16 + jy(0.03) },
        { u: clampU(0.3 + jx(0.05)), v: drop },
        { u: clampU(0.46 + jx(0.05)), v: drop - 0.05 },
        { u: clampU(0.62 + jx(0.05)), v: (drop + crest) * 0.5 },
        { u: clampU(0.76 + jx(0.05)), v: crest },
        { u: clampU(0.92 + jx(0.04)), v: crest + 0.14 },
        { u: clampU(0.97 - rand() * 0.04), v: 0.52 + jy(0.04) },
        { u: clampU(0.8 + jx(0.06)), v: 0.78 + jy(0.03) },
        { u: clampU(0.6 + jx(0.07)), v: 0.84 + jy(0.03) },
        { u: clampU(0.66 + jx(0.06)), v: 1.0 }
      ];
    }

    case 'valley-crest-left': {
      // Mirror: dips into a right-center valley, climbs UP and LEFT over an
      // unoccupied western hill crest, then rounds a broad western headland.
      const drop = (compact ? 0.36 : 0.44) + rand() * 0.06;
      const crest = (compact ? 0.13 : 0.09) + rand() * 0.04;
      return [
        { u: clampU(Math.max(entryU - 0.08, 0.68)), v: 0.16 + jy(0.03) },
        { u: clampU(0.7 + jx(0.05)), v: drop },
        { u: clampU(0.54 + jx(0.05)), v: drop - 0.06 },
        { u: clampU(0.38 + jx(0.05)), v: (drop + crest) * 0.5 },
        { u: clampU(0.24 + jx(0.05)), v: crest },
        { u: clampU(0.08 + jx(0.04)), v: crest + 0.15 },
        { u: clampU(0.03 + rand() * 0.04), v: 0.52 + jy(0.04) },
        { u: clampU(0.22 + jx(0.06)), v: 0.78 + jy(0.03) },
        { u: clampU(0.42 + jx(0.07)), v: 0.84 + jy(0.03) },
        { u: clampU(0.36 + jx(0.06)), v: 1.0 }
      ];
    }

    case 'open-valley-meander': {
      // Smoother, wider valley traverse with a gentle subtle arch (ideal for breather
      // stretches — calmer curvature than mountainous ridge switchbacks).
      const goRight = entryU < 0.52;
      const base: BandPoint[] = [
        { u: clampU(0.28 + jx(0.06)), v: 0.22 + jy(0.03) },
        { u: clampU(0.45 + jx(0.07)), v: 0.36 + jy(0.03) },
        { u: clampU(0.66 + jx(0.06)), v: 0.32 + jy(0.03) },
        { u: clampU(0.84 + jx(0.05)), v: 0.48 + jy(0.04) },
        { u: clampU(0.74 + jx(0.06)), v: 0.76 + jy(0.03) },
        { u: clampU(0.58 + jx(0.06)), v: 1.0 }
      ];
      return goRight ? base : base.map((p) => ({ u: 1 - p.u, v: p.v }));
    }

    case 'ridge-switchback-east': {
      // Mountainous double-shoulder switchback with an upward-bowed central traverse
      // and unoccupied outer promontories on both flanks.
      return [
        { u: clampU(Math.max(entryU + 0.14, 0.62)), v: 0.14 + jy(0.03) },
        { u: clampU(0.86 + jx(0.05)), v: 0.1 + jy(0.03) },
        { u: clampU(0.97 - rand() * 0.04), v: 0.29 + jy(0.03) },
        { u: clampU(0.76 + jx(0.06)), v: 0.45 + jy(0.03) },
        { u: clampU(0.5 + jx(0.06)), v: 0.38 + jy(0.03) },
        { u: clampU(0.24 + jx(0.06)), v: 0.45 + jy(0.03) },
        { u: clampU(0.04 + rand() * 0.04), v: 0.63 + jy(0.03) },
        { u: clampU(0.22 + jx(0.05)), v: 0.8 + jy(0.03) },
        { u: clampU(0.52 + jx(0.06)), v: 0.76 + jy(0.03) },
        { u: clampU(0.74 + jx(0.06)), v: 0.89 + jy(0.02) },
        { u: clampU(0.68 + jx(0.05)), v: 1.0 }
      ];
    }

    case 'ridge-switchback-west': {
      // Asymmetric opposite-handed switchback with a dipping col that climbs UP onto
      // an unoccupied eastern spur before sweeping wide across to the western flank.
      const colDepth = 0.34 + rand() * 0.05;
      const spurCrest = 0.15 + rand() * 0.04;
      const base: BandPoint[] = [
        { u: clampU(0.64 + jx(0.06)), v: 0.14 + jy(0.03) },
        { u: clampU(0.42 + jx(0.06)), v: colDepth },
        { u: clampU(0.24 + jx(0.05)), v: spurCrest },
        { u: clampU(0.06 + rand() * 0.05), v: 0.32 + jy(0.03) },
        { u: clampU(0.16 + jx(0.05)), v: 0.56 + jy(0.03) },
        { u: clampU(0.46 + jx(0.06)), v: 0.52 + jy(0.03) },
        { u: clampU(0.78 + jx(0.06)), v: 0.6 + jy(0.03) },
        { u: clampU(0.95 - rand() * 0.04), v: 0.76 + jy(0.03) },
        { u: clampU(0.76 + jx(0.06)), v: 0.91 + jy(0.02) },
        { u: clampU(0.62 + jx(0.05)), v: 1.0 }
      ];
      return bandIndex % 2 === 1 ? base : base.map((p) => ({ u: 1 - p.u, v: p.v }));
    }

    case 'high-pass-finish': {
      // Final stage ascent: dips into a last valley, climbs over an unoccupied
      // summit ridge, and finishes cleanly on an open broad traverse.
      return [
        { u: clampU(0.5 + jx(0.06)), v: 0.18 },
        { u: clampU(0.32 + jx(0.05)), v: 0.44 },
        { u: clampU(0.18 + jx(0.04)), v: 0.24 },
        { u: clampU(0.08 + rand() * 0.04), v: 0.48 },
        { u: clampU(0.26 + jx(0.05)), v: 0.74 },
        { u: clampU(0.54 + jx(0.05)), v: 0.7 },
        { u: clampU(0.8 + jx(0.04)), v: 0.84 },
        { u: clampU(0.68 + jx(0.04)), v: 1.0 }
      ];
    }
  }
}

/**
 * Step A: Generates ~145 organically varied 2D anchor points spanning the map
 * width (`14%..86%` desktop, `16%..84%` mobile) and converts them into C1
 * smooth cubic Bézier pieces using centripetal Catmull-Rom (`alpha = 0.5`).
 */
function buildFreeFlowingSpline(
  width: number,
  compact: boolean
): { anchors: Point2D[]; pieces: CubicPiece[]; topAnchorY: number } {
  const rand = createRng(0x31c9a7e5);
  const xMinPct = compact ? 16 : 14;
  const xMaxPct = compact ? 84 : 86;
  const xSpanPct = xMaxPct - xMinPct;
  const firstNodeY = compact ? 106 : 126;

  const toX = (u: number) => ((xMinPct + clamp(u, 0, 1) * xSpanPct) / 100) * width;

  const anchors: Point2D[] = [];
  let bandTopY = firstNodeY;
  let lastU = 0.06;

  for (let b = 0; b < BAND_SEQUENCE.length; b++) {
    const spec = BAND_SEQUENCE[b];
    const bandH = compact ? spec.heightCompact : spec.heightDesktop;
    const pts = templatePointsForBand(spec.kind, lastU, rand, b, compact);

    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const p: Point2D = {
        x: toX(pt.u),
        y: bandTopY + pt.v * bandH
      };
      // Avoid duplicate/near-coincident anchor points across band joins
      const prev = anchors[anchors.length - 1];
      if (!prev || dist(prev, p) >= 14) {
        anchors.push(p);
      }
      lastU = pt.u;
    }

    bandTopY += bandH;
  }

  // Convert anchors to C1 cubic Bézier segments via centripetal Catmull-Rom (alpha = 0.5).
  // Centripetal parameterization guarantees zero cusps and zero local self-loops.
  const marginX = compact ? 16 : 24;
  const minY = compact ? 46 : 62;
  const pieces: CubicPiece[] = [];
  const n = anchors.length;

  for (let i = 0; i < n - 1; i++) {
    const p1 = anchors[i];
    const p2 = anchors[i + 1];
    // Phantom endpoints mirror the first/last chords for natural start/end tangents
    const p0 = i > 0 ? anchors[i - 1] : { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y };
    const p3 = i + 2 < n ? anchors[i + 2] : { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y };

    const d1 = Math.max(1e-3, Math.sqrt(dist(p0, p1)));
    const d2 = Math.max(1e-3, Math.sqrt(dist(p1, p2)));
    const d3 = Math.max(1e-3, Math.sqrt(dist(p2, p3)));

    const t0 = 0;
    const t1 = d1;
    const t2 = t1 + d2;
    const t3 = t2 + d3;

    const dt = t2 - t1;
    const m1x =
      dt * ((p1.x - p0.x) / (t1 - t0) - (p2.x - p0.x) / (t2 - t0) + (p2.x - p1.x) / (t2 - t1));
    const m1y =
      dt * ((p1.y - p0.y) / (t1 - t0) - (p2.y - p0.y) / (t2 - t0) + (p2.y - p1.y) / (t2 - t1));

    const m2x =
      dt * ((p2.x - p1.x) / (t2 - t1) - (p3.x - p1.x) / (t3 - t1) + (p3.x - p2.x) / (t3 - t2));
    const m2y =
      dt * ((p2.y - p1.y) / (t2 - t1) - (p3.y - p1.y) / (t3 - t1) + (p3.y - p2.y) / (t3 - t2));

    const c1: Point2D = {
      x: clamp(p1.x + m1x / 3, marginX, width - marginX),
      y: Math.max(minY, p1.y + m1y / 3)
    };
    const c2: Point2D = {
      x: clamp(p2.x - m2x / 3, marginX, width - marginX),
      y: Math.max(minY, p2.y - m2y / 3)
    };

    pieces.push({ p0: p1, c1, c2, p3: p2 });
  }

  return { anchors, pieces, topAnchorY: firstNodeY };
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

function evalCubicTangent(piece: CubicPiece, t: number): Point2D {
  const u = 1 - t;
  const dx =
    3 * u * u * (piece.c1.x - piece.p0.x) +
    6 * u * t * (piece.c2.x - piece.c1.x) +
    3 * t * t * (piece.p3.x - piece.c2.x);
  const dy =
    3 * u * u * (piece.c1.y - piece.p0.y) +
    6 * u * t * (piece.c2.y - piece.c1.y) +
    3 * t * t * (piece.p3.y - piece.c2.y);
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

function buildArcLengthLut(pieces: readonly CubicPiece[], stepsPerPiece = 20): SplineSample[] {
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
      const tan = evalCubicTangent(piece, t);
      lut.push({
        s: totalS,
        pieceIdx: p,
        t,
        x: pt.x,
        y: pt.y,
        tx: tan.x,
        ty: tan.y,
        nx: -tan.y,
        ny: tan.x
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
  const tan = evalCubicTangent(pieces[pieceIdx], t);

  return {
    s: targetS,
    pieceIdx,
    t,
    x: pt.x,
    y: pt.y,
    tx: tan.x,
    ty: tan.y,
    nx: -tan.y,
    ny: tan.x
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
 * Step B: Computes variable arc-length positions for all 39 Koch lessons along
 * the finished spline, driven strictly by `koch-terrain.ts` (short breathers,
 * medium standards, long winding ridges), then runs a deterministic Euclidean
 * clearance pass preserving the tier spacing invariants.
 */
function placeWaypointsByArcLength(
  lut: readonly SplineSample[],
  pieces: readonly CubicPiece[],
  compact: boolean
): SplineSample[] {
  const totalS = lut[lut.length - 1].s;
  const weights: number[] = [0];

  for (let idx = 1; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const terrain = KOCH_TERRAIN[idx];
    const stage = stageForStep(step);
    const stageExtra = step === stage.startStep ? 0.16 : 0;

    let w: number;
    if (terrain.tier === 'breather') {
      w = 0.56 + terrain.climbScore * 0.08;
    } else if (terrain.tier === 'ridge') {
      w = 1.44 + terrain.climbScore * 0.42;
    } else {
      w = 0.9 + terrain.climbScore * 0.28;
    }
    weights.push(w + stageExtra);
  }

  const weightSum = weights.reduce((acc, w) => acc + w, 0);
  const arcLengths: number[] = [0];
  let accum = 0;
  for (let idx = 1; idx < weights.length; idx++) {
    accum += (weights[idx] / weightSum) * totalS;
    arcLengths.push(idx === weights.length - 1 ? totalS : accum);
  }

  // Compute tier arc-length guardrails so the clearance nudge pass can never
  // invert the core breather < ridge arc-length invariant.
  const baseUnit = totalS / weightSum;
  const maxBreatherSpan = baseUnit * 0.78;
  const minRidgeSpan = baseUnit * 1.32;
  const minAnySpan = compact ? 74 : 92;
  const minEuclidDist = compact ? 70 : 88;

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

  // Deterministic clearance pass: if any two nodes come closer than minEuclidDist
  // (e.g. across a deep switchback), nudge the later node gently along the spline.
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
 * Extracts unoccupied hill crests (local Y minima where the trail climbs UP),
 * valley floors (local Y maxima before an ascent), and outer switchback spurs
 * from the finished spline so Marching Squares contours wrap around them.
 */
function extractSplineTerrainFeatures(
  lut: readonly SplineSample[],
  nodeSamples: readonly SplineSample[]
): SplineTerrainFeature[] {
  const features: SplineTerrainFeature[] = [];
  const nearNode = (x: number, y: number, radius: number) =>
    nodeSamples.some((n) => Math.hypot(n.x - x, n.y - y) < radius);
  const nearFeature = (x: number, y: number, radius: number) =>
    features.some((f) => Math.hypot(f.x - x, f.y - y) < radius);

  // Stride across LUT to capture real broad hill crests, valleys, and switchbacks.
  const stride = 10;
  for (let i = stride; i < lut.length - stride; i += 2) {
    const prev = lut[i - stride];
    const curr = lut[i];
    const next = lut[i + stride];

    const dyIn = curr.y - prev.y;
    const dyOut = next.y - curr.y;
    const dxIn = curr.x - prev.x;
    const dxOut = next.x - curr.x;

    // Unoccupied hill crest: trail climbed upward (dyIn < -2.5) then crests downward (dyOut > 2.5)
    if (
      dyIn < -2.5 &&
      dyOut > 2.5 &&
      !nearNode(curr.x, curr.y, 22) &&
      !nearFeature(curr.x, curr.y, 65)
    ) {
      features.push({
        x: curr.x,
        y: curr.y + 18, // tucked slightly inside the arch of the crest
        kind: 'crest',
        strength: 0.95
      });
      continue;
    }

    // Unoccupied valley floor: trail dipped downward (dyIn > 2.5) then turns upward (dyOut < -2.5)
    if (
      dyIn > 2.5 &&
      dyOut < -2.5 &&
      !nearNode(curr.x, curr.y, 22) &&
      !nearFeature(curr.x, curr.y, 65)
    ) {
      features.push({
        x: curr.x,
        y: curr.y,
        kind: 'valley',
        strength: 0.75
      });
      continue;
    }

    // Unoccupied outer horizontal switchback bend
    if (dxIn * dxOut < -20 && !nearNode(curr.x, curr.y, 28) && !nearFeature(curr.x, curr.y, 80)) {
      const inwardDir = dxIn > 0 ? -1 : 1;
      features.push({
        x: curr.x + inwardDir * 24,
        y: curr.y,
        kind: 'switchback',
        strength: 0.82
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

function pointRectDist(px: number, py: number, rect: LabelRect): number {
  const dx = px < rect.left ? rect.left - px : px > rect.right ? px - rect.right : 0;
  const dy = py < rect.top ? rect.top - py : py > rect.bottom ? py - rect.bottom : 0;
  return Math.hypot(dx, dy);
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
  width: number,
  totalHeight: number,
  compact: boolean
): LabelPlacementResult {
  const sample = nodeSamples[nodeIdx];
  const x = sample.x;
  const y = sample.y;
  // Use >= 22px (half of 44px touch target) so labels never touch the hit box
  // or expanded active circle.
  const hitR = Math.max(22, nodeRadii[nodeIdx]);
  const gapH = compact ? 9 : 12;
  const gapV = compact ? 6 : 7;
  const edgePad = compact ? 6 : 12;

  // Conservative text-box estimate covering "Lesson 12 · Current" / "Next unlock"
  const estW = compact ? 92 : 124;
  const estH = nodeIdx < 3 ? (compact ? 32 : 36) : compact ? 22 : 26;

  // Curvature estimate for outward-normal preference
  const prevNode = nodeSamples[Math.max(0, nodeIdx - 1)];
  const nextNode = nodeSamples[Math.min(nodeSamples.length - 1, nodeIdx + 1)];
  const chordMidX = (prevNode.x + nextNode.x) * 0.5;
  const chordMidY = (prevNode.y + nextNode.y) * 0.5;
  const outwardX = x - chordMidX;
  const outwardY = y - chordMidY;
  const outwardLen = Math.hypot(outwardX, outwardY) || 1;
  const outUx = outwardX / outwardLen;
  const outUy = outwardY / outwardLen;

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

      // 1. Canvas edge clipping & narrow-wrap penalty (hard guard: never clip off-canvas)
      if (left < edgePad) score += 25000 + (edgePad - left) * 200;
      if (right > width - edgePad) score += 25000 + (right - (width - edgePad)) * 200;
      if (top < 42) score += 12000 + (42 - top) * 100;
      if (bottom > totalHeight - 12) score += 12000 + (bottom - (totalHeight - 12)) * 100;
      if (availW < estW) score += (estW - availW) * 14;
      if (availW < (compact ? 98 : 114)) score += 650;
      if (availW < 66) score += 18000;

      // 2. Trail polyline slash check: prevent the route spline from cutting across text
      let minSplineDist = Infinity;
      for (let k = 0; k < polyline.length; k++) {
        const pt = polyline[k];
        // Skip the node's own immediate disc interior
        if (Math.hypot(pt.x - x, pt.y - y) < hitR + 3) continue;
        // Fast vertical pre-cull
        if (pt.y < top - 20 || pt.y > bottom + 20) continue;
        const d = pointRectDist(pt.x, pt.y, rect);
        if (d < minSplineDist) minSplineDist = d;
        if (d < 4) {
          score += 3600;
        } else if (d < 12) {
          score += (12 - d) * 110;
        }
      }
      if (minSplineDist < 16) {
        score += (16 - minSplineDist) * 14;
      }

      // 3. Neighboring waypoint circle collision check
      for (let j = 0; j < nodeSamples.length; j++) {
        if (j === nodeIdx) continue;
        const other = nodeSamples[j];
        const otherR = Math.max(23, nodeRadii[j]);
        if (Math.abs(other.y - (top + bottom) * 0.5) > estH + otherR + 18) continue;
        const d = pointRectDist(other.x, other.y, rect);
        if (d < otherR + 8) {
          score += 1800 + (otherR + 8 - d) * 35;
        } else if (d < otherR + 16) {
          score += (otherR + 16 - d) * 14;
        }
      }

      // 4. Placed label collision check (keep generous breathing room between neighbor labels)
      for (let j = 0; j < placedLabels.length; j++) {
        if (j === nodeIdx) continue;
        const otherRect = placedLabels[j];
        if (!otherRect) continue;
        if (rectsOverlap(rect, otherRect, 14)) {
          score += 5000;
        } else if (rectsOverlap(rect, otherRect, 24)) {
          score += 420;
        }
      }

      // 5. Gentle cartographic aesthetics tie-breakers:
      //    - Align with curve normal & outward bend direction
      //    - Slight preference for classic horizontal left/right when the route is vertical
      const cx = (left + right) * 0.5 - x;
      const cy = (top + bottom) * 0.5 - y;
      const cLen = Math.hypot(cx, cy) || 1;
      const dirX = cx / cLen;
      const dirY = cy / cLen;

      // Perpendicularity to local tangent (0 = parallel to trail, 1 = perpendicular to trail)
      const perpToTrail = Math.abs(dirX * sample.nx + dirY * sample.ny);
      score -= perpToTrail * 24;

      // Outward bend alignment
      const outwardAlign = dirX * outUx + dirY * outUy;
      score -= outwardAlign * 14;

      // Slight preference for leaning toward the roomier side of the canvas
      const openSideRight = x < width * 0.5;
      if (isRight === openSideRight) score -= 10;

      // Prefer horizontal side anchors when trail runs mostly vertically through this node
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
 * Places the 7 quiet, unboxed stage markers cleanly tucked near stage transition
 * stretches without overlapping any node circle, placed label, or canvas edge.
 */
function placeStageDividers(
  nodes: readonly TrailNodeLayout[],
  lut: readonly SplineSample[],
  pieces: readonly CubicPiece[],
  width: number,
  compact: boolean
): TrailStageDivider[] {
  const safeMargin = compact ? 92 : 114;
  const estHalfW = compact ? 74 : 84;
  const estHalfH = 13;

  const dividers: TrailStageDivider[] = [];

  // Stage 1 sits cleanly above Lesson 1 near the top-left trailhead
  const firstNode = nodes[0];
  dividers.push({
    stage: KOCH_STAGES[0],
    x: Math.round(clamp(firstNode.x + (compact ? 42 : 12), safeMargin, width - safeMargin)),
    y: compact ? 22 : 34,
    isFirst: true
  });

  // Downsample spline for quick divider crossing checks
  const coarseSpline = lut.filter((_, idx) => idx % 3 === 0);

  for (let sIdx = 1; sIdx < KOCH_STAGES.length; sIdx++) {
    const stage = KOCH_STAGES[sIdx];
    const prevNode = nodes[stage.startStep - 2];
    const nextNode = nodes[stage.startStep - 1];
    if (!prevNode || !nextNode) continue;

    let bestX = Math.round(clamp((prevNode.x + nextNode.x) * 0.5, safeMargin, width - safeMargin));
    let bestY = Math.round((prevNode.y + nextNode.y) * 0.5);
    let bestScore = Infinity;

    for (const frac of [0.3, 0.42, 0.5, 0.58, 0.7]) {
      const sampleS = prevNode.arcLength + (nextNode.arcLength - prevNode.arcLength) * frac;
      const pt = sampleLutAtLength(lut, pieces, sampleS);

      for (const offset of [0, 30, -30, 48, -48]) {
        const cx = clamp(pt.x + pt.nx * offset, safeMargin, width - safeMargin);
        const cy = pt.y + pt.ny * offset;
        const rect: LabelRect = {
          left: cx - estHalfW,
          right: cx + estHalfW,
          top: cy - estHalfH,
          bottom: cy + estHalfH
        };

        let score = Math.abs(frac - 0.5) * 30 + Math.abs(offset) * 0.2;

        // Avoid all 39 node circles and labels
        for (const n of nodes) {
          if (Math.abs(n.y - cy) > 120) continue;
          const dNode = pointRectDist(n.x, n.y, rect);
          if (dNode < 34) score += 1600 + (34 - dNode) * 40;
          if (rectsOverlap(rect, n.labelRect, 8)) score += 1400;
        }

        // Prefer clear open pockets off the trail line itself
        for (const sp of coarseSpline) {
          if (Math.abs(sp.y - cy) > 40) continue;
          const dSp = pointRectDist(sp.x, sp.y, rect);
          if (dSp < 6) score += 220;
        }

        if (score < bestScore) {
          bestScore = score;
          bestX = Math.round(cx);
          bestY = Math.round(cy);
        }
      }
    }

    dividers.push({
      stage,
      x: bestX,
      y: bestY,
      isFirst: false
    });
  }

  return dividers;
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
 * Builds the complete free-flowing topographic trail layout:
 * - Decoupled C1 route spline with genuine non-monotonic Y bends
 * - Variable arc-length Koch waypoint placement
 * - Exact de Casteljau cubic Bézier trail segments
 * - Collision-free 6-anchor cartographic labels
 * - Unboxed stage markers and extracted spline terrain features
 */
export function buildTrailLayout(widthPx: number, compact: boolean): TrailLayout {
  const width = Math.max(240, Math.round(widthPx));
  const nodeSize = nodeDiameterForTier('standard', compact);
  const bottomPad = compact ? 92 : 112;

  // Step A: Build the full free-flowing cartographic spline first
  const { anchors, pieces } = buildFreeFlowingSpline(width, compact);
  const lut = buildArcLengthLut(pieces, 20);
  const totalArcLength = lut[lut.length - 1].s;

  // Step B: Place all 39 Koch lessons by arc length driven by koch-terrain.ts
  const nodeSamples = placeWaypointsByArcLength(lut, pieces, compact);
  const nodeRadii = LESSONS.map(
    (_, idx) => nodeDiameterForTier(KOCH_TERRAIN[idx].tier, compact) / 2
  );

  // Compute total height from the deepest spline point (including valleys below Lesson 39)
  let maxSplineY = 0;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].y > maxSplineY) maxSplineY = lut[i].y;
  }
  const totalHeight = Math.ceil(maxSplineY + bottomPad);

  // Downsample LUT to ~7-9px spacing for fast deterministic polyline collision checks
  const collisionPolyline: SplineSample[] = [];
  let lastKeepS = -999;
  for (let i = 0; i < lut.length; i++) {
    if (lut[i].s - lastKeepS >= 7 || i === lut.length - 1) {
      collisionPolyline.push(lut[i]);
      lastKeepS = lut[i].s;
    }
  }

  // Step C: Collision-free 6-anchor cartographic label placement (with 2-pass mutual relaxation)
  const labelResults: LabelPlacementResult[] = [];
  const placedLabels: LabelRect[] = [];

  for (let idx = 0; idx < LESSONS.length; idx++) {
    const label = chooseCollisionFreeLabel(
      idx,
      nodeSamples,
      nodeRadii,
      collisionPolyline,
      placedLabels,
      width,
      totalHeight,
      compact
    );
    labelResults.push(label);
    placedLabels.push(label.rect);
  }

  // Relaxation passes: re-check each label against all other 38 placed labels so
  // mutual neighbor pairs (especially on 320px/375px mobile) settle cleanly apart.
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (let idx = 0; idx < LESSONS.length; idx++) {
      const refined = chooseCollisionFreeLabel(
        idx,
        nodeSamples,
        nodeRadii,
        collisionPolyline,
        placedLabels,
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

  // Step D: Exact de Casteljau cubic Bézier segments split at the 39 arc-length nodes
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

  const dividers = placeStageDividers(nodes, lut, pieces, width, compact);
  const terrainFeatures = extractSplineTerrainFeatures(lut, nodeSamples);

  return {
    width,
    totalHeight,
    nodeSize,
    totalArcLength,
    anchorCount: anchors.length,
    nodes,
    dividers,
    segments,
    splineSamples: collisionPolyline,
    terrainFeatures
  };
}
