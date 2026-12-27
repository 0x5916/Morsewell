import { LESSONS } from '../../training/sequence';
import { DEFAULT_MASTERY_POLICY, type CharacterMastery } from '../../training/v2/types';

export {
  DEFAULT_ROUTE_SEED,
  KOCH_STAGES,
  ROUTE_SEED_STORAGE_KEY,
  buildTrailLayout,
  hasPolylineSelfIntersection,
  isSmallPunctuation,
  isTallPunctuation,
  minNonAdjacentSplineClearance,
  mulberry32,
  nextRouteSeed,
  nodeDiameterForTier,
  normalizeRouteSeed,
  stageForStep,
  trailPhysicsForViewport,
  type KochStage,
  type LabelRect,
  type Point2D,
  type SplineSample,
  type SplineTerrainFeature,
  type TrailLabelAnchor,
  type TrailLabelSide,
  type TrailLayout,
  type TrailNodeLayout,
  type TrailPhysics,
  type TrailSegment,
  type TrailStageDivider
} from './trail-geometry';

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
