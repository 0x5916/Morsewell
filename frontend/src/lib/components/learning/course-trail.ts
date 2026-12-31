import { LESSONS } from '../../training/sequence';
import { DEFAULT_MASTERY_POLICY, type CharacterMastery } from '../../training/v2/types';

export {
  DEFAULT_ROUTE_SEED,
  KOCH_STAGES,
  ROUTE_SEED_STORAGE_KEY,
  buildTrailLayout,
  isSmallPunctuation,
  isTallPunctuation,
  nextRouteSeed,
  normalizeRouteSeed
} from './trail-geometry';

function resolveLessonMasteries(
  step: number,
  masteryMap: ReadonlyMap<string, CharacterMastery>,
  remainingMasteries?: readonly CharacterMastery[]
): Array<CharacterMastery | undefined> {
  const chars = (LESSONS[step - 1] ?? '').split('');
  const remainingByChar = remainingMasteries?.length
    ? new Map(remainingMasteries.map((item) => [item.character, item]))
    : null;
  return chars.map((ch) => remainingByChar?.get(ch) ?? masteryMap.get(ch));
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
  const masteries = resolveLessonMasteries(step, masteryMap, remainingMasteries);
  if (masteries.length === 0) return 0;

  let total = 0;
  for (const mastery of masteries) {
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
  return Math.max(0, Math.min(1, total / masteries.length));
}

/** True when at least one new character introduced by `step` has scored attempts. */
export function lessonHasPartialProgress(
  step: number,
  masteryMap: ReadonlyMap<string, CharacterMastery>,
  remainingMasteries?: readonly CharacterMastery[]
): boolean {
  return resolveLessonMasteries(step, masteryMap, remainingMasteries).some(
    (mastery) => (mastery?.totalAttempts ?? 0) > 0
  );
}
