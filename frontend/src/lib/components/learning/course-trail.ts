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

export interface TrailNodeLayout {
  step: number;
  chars: string;
  stage: KochStage;
  xPct: number;
  x: number;
  y: number;
  labelSide: 'left' | 'right';
}

export interface TrailStageDivider {
  stage: KochStage;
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

export function stageForStep(step: number): KochStage {
  return (
    KOCH_STAGES.find((stage) => step >= stage.startStep && step <= stage.endStep) ??
    KOCH_STAGES[KOCH_STAGES.length - 1]
  );
}

/**
 * Computes exact waypoint coordinates, etched stage dividers, and C1-continuous
 * cubic Bézier spline segments connecting all 39 Koch lessons.
 */
export function buildTrailLayout(widthPx: number, compact: boolean): TrailLayout {
  const width = Math.max(240, Math.round(widthPx));
  const nodeSize = compact ? 52 : 60;
  const topDividerY = compact ? 16 : 18;
  const firstNodeY = compact ? 70 : 78;
  const stepGap = compact ? 84 : 96;
  const stageGap = compact ? 72 : 84;
  const bottomPad = compact ? 64 : 76;

  const nodes: TrailNodeLayout[] = [];
  const dividers: TrailStageDivider[] = [{ stage: KOCH_STAGES[0], y: topDividerY, isFirst: true }];

  let y = firstNodeY;
  for (let idx = 0; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const stage = stageForStep(step);
    if (idx > 0 && step === stage.startStep) {
      const prevY = nodes[idx - 1].y;
      y = prevY + stepGap + stageGap;
      dividers.push({
        stage,
        y: Math.round((prevY + y) / 2),
        isFirst: false
      });
    } else if (idx > 0) {
      y = nodes[idx - 1].y + stepGap;
    }

    const wave = Math.sin(idx * 0.92 - 0.85);
    const xPct = compact ? 22 + 9 * wave : 46 + 23 * wave;
    const x = (xPct / 100) * width;
    const labelSide: 'left' | 'right' = !compact && xPct > 53 ? 'left' : 'right';

    nodes.push({
      step,
      chars: LESSONS[idx],
      stage,
      xPct,
      x,
      y,
      labelSide
    });
  }

  const tangents = nodes.map((node, idx) => {
    const prev = nodes[Math.max(0, idx - 1)];
    const next = nodes[Math.min(nodes.length - 1, idx + 1)];
    return {
      x: (next.x - prev.x) * 0.42,
      y: (next.y - prev.y) * 0.42
    };
  });

  const segments: TrailSegment[] = [];
  for (let idx = 0; idx < nodes.length - 1; idx++) {
    const p1 = nodes[idx];
    const p2 = nodes[idx + 1];
    const t1 = tangents[idx];
    const t2 = tangents[idx + 1];
    const dy = p2.y - p1.y;
    const cp1x = p1.x + t1.x * 0.36;
    const cp1y = p1.y + Math.min(dy * 0.52, Math.max(dy * 0.28, t1.y * 0.36));
    const cp2x = p2.x - t2.x * 0.36;
    const cp2y = p2.y - Math.min(dy * 0.52, Math.max(dy * 0.28, t2.y * 0.36));

    segments.push({
      fromStep: p1.step,
      toStep: p2.step,
      d: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    });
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
