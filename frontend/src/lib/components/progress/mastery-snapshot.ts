import { getLessonCharacterSet, LESSONS } from '../../training/sequence';
import type { CharacterMastery } from '../../training/v2/types';

export type OverviewTileStatus = 'mastered' | 'review' | 'in-progress';

export interface OverviewMasteryTile {
  character: string;
  status: OverviewTileStatus;
  totalAttempts: number;
  rollingAccuracy: number;
  medianLatencyMs: number | null;
  lastPractisedAt: string | null;
}

export interface MasterySnapshotData {
  masteredCount: number;
  reviewCount: number;
  inProgressCount: number;
  upcomingCount: number;
  tiles: OverviewMasteryTile[];
  upcomingPreview: string[];
  upcomingRemainder: number;
}

const ALL_COURSE_CHARS = LESSONS.join('').split('');
const COURSE_INDEX = new Map(ALL_COURSE_CHARS.map((ch, idx) => [ch, idx]));

/**
 * Derive the Progress Overview character mastery snapshot.
 * Caps visible tiles at `maxTiles` (default 6) so advanced learners never face
 * a 40-card wall: prioritizes current/in-progress and needs-review characters,
 * then fills remaining slots with the most recently practiced mastered letters.
 */
export function buildMasterySnapshot(
  masteryMap: ReadonlyMap<string, CharacterMastery>,
  unlockedStep: number,
  maxTiles = 6,
  maxUpcoming = 6
): MasterySnapshotData {
  const clampedStep = Math.max(1, Math.min(LESSONS.length, unlockedStep));
  const unlockedChars = new Set(getLessonCharacterSet(clampedStep));
  const currentLessonChars = new Set((LESSONS[clampedStep - 1] ?? '').split(''));

  const mastered: OverviewMasteryTile[] = [];
  const review: OverviewMasteryTile[] = [];
  const inProgress: OverviewMasteryTile[] = [];
  const upcoming: string[] = [];

  for (const character of ALL_COURSE_CHARS) {
    const record = masteryMap.get(character);
    const status = record?.status ?? 'new';
    const attempts = record?.totalAttempts ?? 0;

    if (status === 'stable') {
      mastered.push({
        character,
        status: 'mastered',
        totalAttempts: attempts,
        rollingAccuracy: record?.rollingAccuracy ?? 0,
        medianLatencyMs: record?.medianLatencyMs ?? null,
        lastPractisedAt: record?.lastPractisedAt ?? null
      });
    } else if (status === 'review') {
      review.push({
        character,
        status: 'review',
        totalAttempts: attempts,
        rollingAccuracy: record?.rollingAccuracy ?? 0,
        medianLatencyMs: record?.medianLatencyMs ?? null,
        lastPractisedAt: record?.lastPractisedAt ?? null
      });
    } else if (status === 'learning' || unlockedChars.has(character)) {
      inProgress.push({
        character,
        status: 'in-progress',
        totalAttempts: attempts,
        rollingAccuracy: record?.rollingAccuracy ?? 0,
        medianLatencyMs: record?.medianLatencyMs ?? null,
        lastPractisedAt: record?.lastPractisedAt ?? null
      });
    } else {
      upcoming.push(character);
    }
  }

  // Prioritize: current lesson's in-progress chars first, then needs-review,
  // then other in-progress chars, then most recently practiced mastered chars.
  const currentInProgress = inProgress.filter((t) => currentLessonChars.has(t.character));
  const otherInProgress = inProgress.filter((t) => !currentLessonChars.has(t.character));

  const masteredByRecency = [...mastered].sort((a, b) => {
    const ta = a.lastPractisedAt ? Date.parse(a.lastPractisedAt) : 0;
    const tb = b.lastPractisedAt ? Date.parse(b.lastPractisedAt) : 0;
    if (tb !== ta) return tb - ta;
    return (COURSE_INDEX.get(b.character) ?? 0) - (COURSE_INDEX.get(a.character) ?? 0);
  });

  const prioritized = [
    ...currentInProgress,
    ...review,
    ...otherInProgress,
    ...masteredByRecency
  ].slice(0, maxTiles);

  // Display the selected tiles in natural course order so K, M, R read left-to-right.
  prioritized.sort(
    (a, b) => (COURSE_INDEX.get(a.character) ?? 0) - (COURSE_INDEX.get(b.character) ?? 0)
  );

  return {
    masteredCount: mastered.length,
    reviewCount: review.length,
    inProgressCount: inProgress.length,
    upcomingCount: upcoming.length,
    tiles: prioritized,
    upcomingPreview: upcoming.slice(0, maxUpcoming),
    upcomingRemainder: Math.max(0, upcoming.length - maxUpcoming)
  };
}
