import { describe, expect, it } from 'vitest';
import type { LearningSnapshot } from './data/learning-snapshot';
import { nextLearningBoundary } from './learning-time-boundaries';
import { LEARNING_POLICY as P } from './training/learning-policy/policy';

const NOW = Date.parse('2026-12-12T00:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function snapshot(characters: Partial<LearningSnapshot['characters'][number]>[]): LearningSnapshot {
  return {
    characters: characters.map((patch) => ({
      character: 'K',
      current: { freshness: 'none', criterion: 'insufficient' },
      lastAssessedAt: null,
      review: null,
      ...patch
    }))
  } as unknown as LearningSnapshot;
}

describe('time-dependent learning boundaries', () => {
  it('returns null when nothing is scheduled to change', () => {
    expect(
      nextLearningBoundary(snapshot([{ current: { freshness: 'stale' } as never }]), NOW)
    ).toBeNull();
  });

  it('schedules the earliest future review boundary', () => {
    const soon = NOW + 60_000;
    const later = NOW + 120_000;
    const boundary = nextLearningBoundary(
      snapshot([
        {
          review: {
            dueAt: iso(later),
            actionableAt: iso(soon),
            coldEligibleAt: iso(later),
            ready: false
          } as never
        }
      ]),
      NOW
    );
    expect(boundary).toEqual({ at: soon, reason: 'review-actionable' });
  });

  it('ignores past boundaries and schedules evidence staleness for recent checks', () => {
    const assessed = NOW - 1_000;
    const boundary = nextLearningBoundary(
      snapshot([
        {
          current: { freshness: 'recent' } as never,
          lastAssessedAt: iso(assessed),
          review: {
            dueAt: iso(NOW - 60_000),
            actionableAt: null,
            coldEligibleAt: null,
            ready: true
          } as never
        }
      ]),
      NOW
    );
    expect(boundary).toEqual({ at: assessed + P.freshnessMs, reason: 'evidence-stale' });
  });
});
