import { LESSONS } from '../../training/sequence';
import { DEFAULT_MASTERY_POLICY, type CharacterMastery } from '../../training/v2/types';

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

/**
 * Asymmetric, organic river-bend horizontal anchors (% of map width) across all 39
 * Koch lessons. Stays within 18%–60% on desktop so every right-hand inline label
 * always has generous room without flipping sides or clipping.
 */
const DESKTOP_X_PCT: readonly number[] = [
  // Stage 1: L1–L5 (KM, R, S, U, A)
  20, 56, 58, 30, 18,
  // Stage 2: L6–L11 (P, T, L, O, W, I)
  38, 58, 46, 22, 20, 48,
  // Stage 3: L12–L17 (., N, J, E, F, 0)
  54, 26, 18, 44, 60, 42,
  // Stage 4: L18–L23 (Y, ,, V, G, 5, /)
  20, 24, 54, 58, 32, 18,
  // Stage 5: L24–L29 (Q, 9, Z, H, 3, 8)
  36, 58, 48, 22, 18, 44,
  // Stage 6: L30–L34 (B, ?, 4, 2, 7)
  58, 50, 24, 18, 42,
  // Stage 7: L35–L39 (C, 1, D, 6, X)
  58, 46, 22, 24, 48
];

export interface TrailNodeLayout {
  step: number;
  chars: string;
  stage: KochStage;
  xPct: number;
  x: number;
  y: number;
  labelSide: 'right';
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

/** Evaluates a cubic Bézier point at parameter t in [0, 1]. */
function cubicAt(p0: number, c1: number, c2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p3;
}

/**
 * Computes exact waypoint coordinates, trail-anchored etched stage markers, and
 * flowing C1-continuous cursive cubic Bézier segments connecting all 39 Koch lessons.
 */
export function buildTrailLayout(widthPx: number, compact: boolean): TrailLayout {
  const width = Math.max(240, Math.round(widthPx));
  const nodeSize = compact ? 52 : 60;
  const topDividerY = compact ? 18 : 20;
  const firstNodeY = compact ? 72 : 82;
  const stepGap = compact ? 86 : 102;
  const stageGap = compact ? 64 : 76;
  const bottomPad = compact ? 64 : 80;

  const nodes: TrailNodeLayout[] = [];

  let y = firstNodeY;
  for (let idx = 0; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const stage = stageForStep(step);
    if (idx > 0 && step === stage.startStep) {
      y = nodes[idx - 1].y + stepGap + stageGap;
    } else if (idx > 0) {
      y = nodes[idx - 1].y + stepGap;
    }

    const desktopPct = DESKTOP_X_PCT[idx] ?? 38;
    // Map desktop 18–60% cleanly into mobile 14–35% so right-side labels never clip at 320px/375px.
    const xPct = compact ? 14 + ((desktopPct - 18) / (60 - 18)) * 21 : desktopPct;
    const x = (xPct / 100) * width;

    nodes.push({
      step,
      chars: LESSONS[idx],
      stage,
      xPct,
      x,
      y,
      labelSide: 'right'
    });
  }

  // Compute C1-continuous tangents that produce wide horizontal S-bends on crossings
  // and rounded outward river-hairpin turns on same-side pairs (zero straight diagonals).
  const centerX = compact ? width * 0.245 : width * 0.39;
  const hairpinBow = compact ? 22 : 44;

  const tangents = nodes.map((node, idx) => {
    const prev = nodes[idx - 1];
    const next = nodes[idx + 1];
    const dyIn = prev ? node.y - prev.y : stepGap;
    const dyOut = next ? next.y - node.y : stepGap;
    const baseVy = Math.min(dyIn, dyOut) * 0.56;

    const sameSideNext =
      next !== undefined && Math.abs(next.x - node.x) < (compact ? width * 0.08 : width * 0.12);
    const sameSidePrev =
      prev !== undefined && Math.abs(prev.x - node.x) < (compact ? width * 0.08 : width * 0.12);

    let vx = 0;
    if (sameSideNext && !sameSidePrev) {
      // Entering a rounded left or right hairpin turn: bow outward smoothly.
      vx = node.x >= centerX ? hairpinBow : -hairpinBow;
    } else if (sameSidePrev && !sameSideNext) {
      // Exiting a rounded left or right hairpin turn: curve smoothly back inward.
      vx = node.x >= centerX ? -hairpinBow : hairpinBow;
    } else if (prev && next) {
      // Single crest or crossing: vertical-biased S-curve tangent with subtle flow.
      const prevLeft = prev.x < node.x;
      const nextLeft = next.x < node.x;
      if (prevLeft !== nextLeft) {
        // Monotonic crossing (left->mid->right or right->mid->left): gentle S-tension
        // so consecutive crossings read as sweeping curves rather than straight diagonals.
        vx = (next.x - prev.x) * 0.08;
      } else {
        // Local left/right apex: vertical tangent gives a lush rounded turn.
        vx = 0;
      }
    }

    return { vx, vy: baseVy };
  });

  const segments: TrailSegment[] = [];
  const dividers: TrailStageDivider[] = [
    {
      stage: KOCH_STAGES[0],
      x: Math.max(92, Math.min(width - 92, Math.round(nodes[0].x + (compact ? 42 : 54)))),
      y: topDividerY,
      isFirst: true
    }
  ];

  for (let idx = 0; idx < nodes.length - 1; idx++) {
    const p1 = nodes[idx];
    const p2 = nodes[idx + 1];
    const t1 = tangents[idx];
    const t2 = tangents[idx + 1];
    const dy = p2.y - p1.y;
    const scale1 = Math.min(0.62, Math.max(0.46, t1.vy / dy));
    const scale2 = Math.min(0.62, Math.max(0.46, t2.vy / dy));

    const cp1x = p1.x + t1.vx;
    const cp1y = p1.y + dy * scale1;
    const cp2x = p2.x - t2.vx;
    const cp2y = p2.y - dy * scale2;

    segments.push({
      fromStep: p1.step,
      toStep: p2.step,
      d: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    });

    if (p2.step === p2.stage.startStep && p2.stage.number > 1) {
      const midX = cubicAt(p1.x, cp1x, cp2x, p2.x, 0.5);
      const midY = cubicAt(p1.y, cp1y, cp2y, p2.y, 0.5);
      const safeMargin = compact ? 96 : 112;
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
