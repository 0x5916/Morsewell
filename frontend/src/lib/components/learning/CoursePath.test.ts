import { describe, expect, it } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { LESSONS } from '../../training/sequence';
import type { CharacterMastery } from '../../training/v2/types';
import CoursePath from './CoursePath.svelte';

const emptyCurrent = createRawSnippet(() => ({
  render: () => '<div>Current lesson studio</div>'
}));

function stableMastery(character: string): CharacterMastery {
  return {
    character,
    status: 'stable',
    totalAttempts: 12,
    correctAttempts: 12,
    rollingAccuracy: 1,
    medianLatencyMs: 900,
    replayRate: 0,
    sessionCount: 2,
    lastPractisedAt: '2026-10-16T12:00:00.000Z',
    dueForReviewAt: null,
    updatedAt: '2026-10-16T12:00:00.000Z'
  };
}

describe('CoursePath Koch Course Roadmap', () => {
  it('renders the connected immediate spine and all 39 roadmap nodes on Lesson 1 without a collapsed disclosure', () => {
    const { body } = render(CoursePath, {
      props: {
        currentStep: 1,
        unlockedStep: 1,
        current: emptyCurrent,
        onSelectStep: () => {}
      }
    });

    expect(body).not.toContain('course-browse');
    expect(body).not.toContain('<details');
    expect(body).toContain('Your course');
    expect(body).toContain('1 of 39 lessons unlocked');
    expect(body).toContain('All 39 lessons');

    const tileSteps = [...body.matchAll(/data-step="(\d+)"/g)].map((match) => Number(match[1]));
    expect(tileSteps).toEqual(Array.from({ length: LESSONS.length }, (_, i) => i + 1));

    expect(body).toContain('data-step="1" data-state="current" aria-current="step"');
    expect(body).toContain('K M');
    expect(body).toContain('data-step="2" data-state="next"');
    expect(body).toContain('data-step="14" data-state="locked"');
    expect(body).toContain('aria-label="Lesson 1: K, M, Current lesson"');
    expect(body).toContain('aria-label="Lesson 2: Adds R, Locked"');
    expect(body).toContain('aria-label="Lesson 14: Adds J, Locked"');
    expect(body).toContain('Next unlock: Lesson 2 · Adds ');
  });

  it('renders completed, current, next, and locked states on mid-course Lesson 12', () => {
    const masteredChars = LESSONS.slice(0, 11).join('').split('');
    const masteryMap = new Map(masteredChars.map((ch) => [ch, stableMastery(ch)]));

    const { body } = render(CoursePath, {
      props: {
        currentStep: 12,
        unlockedStep: 12,
        masteryMap,
        current: emptyCurrent,
        onSelectStep: () => {}
      }
    });

    expect(body).toContain('12 of 39 lessons unlocked');
    expect(body).toContain('data-step="1" data-state="unlocked"');
    expect(body).toContain('data-step="11" data-state="unlocked"');
    expect(body).toContain('data-step="12" data-state="current" aria-current="step"');
    expect(body).toContain('data-step="13" data-state="next"');
    expect(body).toContain('data-step="14" data-state="locked"');
    expect(body).toContain('roadmap-dot is-stable');
    expect(body).toContain('rail-seg is-active');
    expect(body).toContain('Next unlock: Lesson 13 · Adds ');
  });

  it('shows all 39 lessons unlocked on course completion', () => {
    const allChars = LESSONS.join('').split('');
    const masteryMap = new Map(allChars.map((ch) => [ch, stableMastery(ch)]));

    const { body } = render(CoursePath, {
      props: {
        currentStep: 39,
        unlockedStep: 39,
        masteryMap,
        current: emptyCurrent,
        onSelectStep: () => {}
      }
    });

    expect(body).toContain('39 of 39 lessons unlocked');
    expect(body).not.toContain('data-state="locked"');
    expect(body).not.toContain('data-state="next"');
    expect(body).toContain('data-step="39" data-state="current" aria-current="step"');
  });
});
