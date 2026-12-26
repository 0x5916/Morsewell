import { describe, expect, it } from 'vitest';
import { LESSONS } from '../../training/sequence';
import type { CharacterMastery } from '../../training/v2/types';
import {
  buildCourseCharactersView,
  buildMasterySnapshot,
  masteryStatusFor
} from './mastery-snapshot';

function mastery(
  character: string,
  status: CharacterMastery['status'],
  overrides: Partial<CharacterMastery> = {}
): CharacterMastery {
  const totalAttempts = status === 'stable' ? 12 : status === 'new' ? 0 : 6;
  return {
    character,
    status,
    totalAttempts,
    correctAttempts: status === 'stable' ? totalAttempts : Math.round(totalAttempts * 0.75),
    rollingAccuracy: status === 'stable' ? 1 : 0.75,
    medianLatencyMs: status === 'new' ? null : 950,
    replayRate: 0,
    sessionCount: status === 'stable' ? 2 : 1,
    lastPractisedAt: status === 'new' ? null : '2026-12-25T10:00:00.000Z',
    dueForReviewAt: null,
    updatedAt: '2026-12-25T10:00:00.000Z',
    ...overrides
  };
}

describe('buildMasterySnapshot', () => {
  it('shows K, M mastered and R in progress at Lesson 2 with 37 upcoming', () => {
    const map = new Map<string, CharacterMastery>([
      ['K', mastery('K', 'stable', { lastPractisedAt: '2026-12-25T09:00:00.000Z' })],
      ['M', mastery('M', 'stable', { lastPractisedAt: '2026-12-25T09:30:00.000Z' })],
      ['R', mastery('R', 'new')]
    ]);
    const result = buildMasterySnapshot(map, 2);
    expect(result.masteredCount).toBe(2);
    expect(result.inProgressCount).toBe(1);
    expect(result.reviewCount).toBe(0);
    expect(result.upcomingCount).toBe(37);
    expect(result.tiles.map((t) => [t.character, t.status])).toEqual([
      ['K', 'mastered'],
      ['M', 'mastered'],
      ['R', 'in-progress']
    ]);
    expect(result.upcomingPreview).toEqual(['S', 'U', 'A', 'P', 'T', 'L']);
    expect(result.upcomingRemainder).toBe(31);
  });

  it('caps tiles at 6 for Lesson 35 learners while prioritizing current, review, and recent mastered', () => {
    const allChars = LESSONS.join('').split('');
    const map = new Map<string, CharacterMastery>();
    // First 35 chars mastered (steps 1..34), with K marked needs-review and step 35 in progress.
    for (let i = 0; i < 35; i++) {
      const ch = allChars[i];
      if (ch === 'K') {
        map.set(ch, mastery(ch, 'review', { lastPractisedAt: '2026-12-01T00:00:00.000Z' }));
      } else {
        map.set(
          ch,
          mastery(ch, 'stable', {
            lastPractisedAt: new Date(Date.UTC(2026, 11, 1) + i * 3600_000).toISOString()
          })
        );
      }
    }
    const currentChar = LESSONS[34]; // Lesson 35 new character
    map.set(currentChar, mastery(currentChar, 'new'));

    const result = buildMasterySnapshot(map, 35);
    expect(result.tiles).toHaveLength(6);
    expect(result.tiles.map((t) => t.character)).toContain('K');
    expect(result.tiles.map((t) => t.character)).toContain(currentChar);
    expect(result.reviewCount).toBe(1);
    expect(result.inProgressCount).toBe(1);
    expect(result.masteredCount).toBe(34);
    expect(result.upcomingCount).toBe(4);
    expect(result.upcomingRemainder).toBe(0);
  });
});

describe('buildCourseCharactersView', () => {
  it('separates unlocked unrecorded characters and upcoming Koch progression', () => {
    const map = new Map<string, CharacterMastery>([
      ['K', mastery('K', 'stable')],
      ['M', mastery('M', 'stable')],
      ['R', mastery('R', 'new')]
    ]);
    const view = buildCourseCharactersView(map, 2, new Set(['K', 'M']));
    expect(view.summary).toEqual({
      masteredCount: 2,
      reviewCount: 0,
      inProgressCount: 1,
      upcomingCount: 37
    });
    expect(view.unlockedUnrecorded).toEqual([{ character: 'R', step: 2 }]);
    expect(view.upcoming).toHaveLength(37);
    expect(view.upcoming[0]).toEqual({ character: 'S', step: 3 });
    expect(masteryStatusFor(map.get('K'))).toBe('mastered');
    expect(masteryStatusFor(map.get('R'))).toBe('in-progress');
  });
});
