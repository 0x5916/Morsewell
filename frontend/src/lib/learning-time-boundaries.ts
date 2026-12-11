/**
 * Time-dependent learning-policy boundaries.
 *
 * Snapshot projections evaluate `now`: review readiness flips at `dueAt` /
 * `actionableAt`, and current-evidence freshness becomes stale after
 * `LEARNING_POLICY.freshnessMs`. When projections are no longer triggered by
 * unrelated synchronization events, these transitions need an explicit timer so
 * a settled page still updates on time.
 */
import type { LearningSnapshot } from './data/learning-snapshot';
import { LEARNING_POLICY as P } from './training/learning-policy/policy';

export type LearningTimeBoundaryReason =
  'review-due' | 'review-actionable' | 'review-cold-gap' | 'evidence-stale';

export interface LearningTimeBoundary {
  at: number;
  reason: LearningTimeBoundaryReason;
}

const time = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : null;
};

/**
 * Earliest future instant at which a time-dependent learning classification can
 * change, or null when nothing in the projection is scheduled to flip.
 */
export function nextLearningBoundary(
  snapshot: LearningSnapshot,
  now = Date.now()
): LearningTimeBoundary | null {
  let earliest: LearningTimeBoundary | null = null;
  const consider = (at: number | null, reason: LearningTimeBoundaryReason) => {
    if (at === null || at <= now) return;
    if (!earliest || at < earliest.at) earliest = { at, reason };
  };
  for (const character of snapshot.characters) {
    const review = character.review;
    if (review) {
      consider(time(review.dueAt), 'review-due');
      consider(time(review.actionableAt), 'review-actionable');
      consider(time(review.coldEligibleAt), 'review-cold-gap');
    }
    if (character.current.freshness === 'recent') {
      const assessed = time(character.lastAssessedAt);
      if (assessed !== null) consider(assessed + P.freshnessMs, 'evidence-stale');
    }
  }
  return earliest;
}
