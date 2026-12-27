import { describe, expect, it } from 'vitest';
import { createRawSnippet } from 'svelte';
import { render } from 'svelte/server';
import { LESSONS } from '../../training/sequence';
import type { CharacterMastery } from '../../training/v2/types';
import {
  KOCH_STAGES,
  buildTrailLayout,
  deriveLessonUnlockProgress,
  lessonHasPartialProgress
} from './course-trail';
import CoursePath from './CoursePath.svelte';

const emptyCurrent = createRawSnippet(() => ({
  render: () => '<div>Current lesson cockpit</div>'
}));

function makeMastery(
  character: string,
  overrides: Partial<CharacterMastery> = {}
): CharacterMastery {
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
    updatedAt: '2026-10-16T12:00:00.000Z',
    ...overrides
  };
}

describe('course-trail geometry and unlock progress', () => {
  it('partitions all 39 lessons into 7 cumulative Koch character stages totaling 40 characters', () => {
    expect(KOCH_STAGES).toHaveLength(7);
    expect(KOCH_STAGES[0].startStep).toBe(1);
    expect(KOCH_STAGES[6].endStep).toBe(LESSONS.length);
    for (const stage of KOCH_STAGES) {
      const cumulative = LESSONS.slice(0, stage.endStep).join('').length;
      expect(cumulative).toBe(stage.cumulativeChars);
    }
  });

  it('builds full-width, terrain-driven waypoints with side-aware labels and connected Bézier segments', () => {
    for (const [width, compact] of [
      [720, false],
      [288, true]
    ] as const) {
      const layout = buildTrailLayout(width, compact);
      expect(layout.nodes).toHaveLength(39);
      expect(layout.dividers).toHaveLength(7);
      expect(layout.segments).toHaveLength(38);
      expect(layout.nodeSize).toBeGreaterThanOrEqual(44);

      for (let i = 0; i < layout.segments.length; i++) {
        const seg = layout.segments[i];
        const from = layout.nodes[i];
        const to = layout.nodes[i + 1];
        expect(seg.fromStep).toBe(from.step);
        expect(seg.toStep).toBe(to.step);
        expect(seg.d.startsWith(`M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C`)).toBe(true);
        expect(seg.d.endsWith(`${to.x.toFixed(1)} ${to.y.toFixed(1)}`)).toBe(true);
      }

      const xPcts = layout.nodes.map((n) => n.xPct);
      const minX = Math.min(...xPcts);
      const maxX = Math.max(...xPcts);
      if (compact) {
        expect(minX).toBeGreaterThanOrEqual(19.9);
        expect(maxX).toBeLessThanOrEqual(80.1);
        expect(minX).toBeLessThanOrEqual(26);
        expect(maxX).toBeGreaterThanOrEqual(74);
      } else {
        expect(minX).toBeGreaterThanOrEqual(17.9);
        expect(maxX).toBeLessThanOrEqual(82.1);
        expect(minX).toBeLessThanOrEqual(24);
        expect(maxX).toBeGreaterThanOrEqual(76);
      }

      // Labels flip cleanly onto the open side and never exceed canvas bounds.
      const leftLabels = layout.nodes.filter((n) => n.labelSide === 'left');
      const rightLabels = layout.nodes.filter((n) => n.labelSide === 'right');
      expect(leftLabels.length).toBeGreaterThan(8);
      expect(rightLabels.length).toBeGreaterThan(8);

      for (const node of layout.nodes) {
        expect(node.diameter).toBeGreaterThanOrEqual(44);
        expect(node.labelSide).toBe(node.xPct < 50 ? 'right' : 'left');
        const outerR = node.diameter / 2 + (node.tier === 'ridge' ? 5 : 0);
        const gap = compact ? 10 : 12;
        if (node.labelSide === 'right') {
          expect(node.x + outerR + gap + node.labelMaxPx).toBeLessThanOrEqual(layout.width);
        } else {
          expect(node.x - outerR - gap - node.labelMaxPx).toBeGreaterThanOrEqual(0);
        }
      }

      // Cartographic tier sizing & variable stride: breathers are compact, ridges stretch.
      const breather = layout.nodes.find((n) => n.tier === 'breather')!;
      const standard = layout.nodes.find((n) => n.tier === 'standard')!;
      const ridge = layout.nodes.find((n) => n.tier === 'ridge')!;
      expect(breather.diameter).toBeLessThan(standard.diameter);
      expect(standard.diameter).toBeLessThan(ridge.diameter);

      const intraStageBreatherDys = layout.nodes
        .slice(1)
        .filter(
          (n, idx) => n.tier === 'breather' && n.stage.number === layout.nodes[idx].stage.number
        )
        .map((n) => n.y - layout.nodes[n.step - 2].y);
      const intraStageRidgeDys = layout.nodes
        .slice(1)
        .filter((n, idx) => n.tier === 'ridge' && n.stage.number === layout.nodes[idx].stage.number)
        .map((n) => n.y - layout.nodes[n.step - 2].y);
      expect(Math.max(...intraStageBreatherDys)).toBeLessThan(Math.min(...intraStageRidgeDys));

      expect(layout.dividers.every((div) => div.x > 0 && div.x < layout.width)).toBe(true);
    }
  });

  it('computes partial unlock progress cleanly for active frontier lessons', () => {
    const empty = new Map<string, CharacterMastery>();
    expect(deriveLessonUnlockProgress(1, empty)).toBe(0);
    expect(lessonHasPartialProgress(1, empty)).toBe(false);

    const partial = new Map<string, CharacterMastery>([
      ['K', makeMastery('K', { status: 'learning', totalAttempts: 5, sessionCount: 1 })],
      ['M', makeMastery('M', { status: 'learning', totalAttempts: 4, sessionCount: 1 })]
    ]);
    const ratio = deriveLessonUnlockProgress(1, partial);
    expect(ratio).toBeGreaterThan(0.35);
    expect(ratio).toBeLessThan(0.5);
    expect(lessonHasPartialProgress(1, partial)).toBe(true);
    expect(deriveLessonUnlockProgress(39, empty, [], true)).toBe(1);
  });
});

describe('CoursePath Topographic Trail Map', () => {
  it('renders all 39 trail nodes, tier rings, side-aware labels, 7 dividers, and Cockpit progress on Lesson 1', () => {
    const partial = new Map<string, CharacterMastery>([
      ['K', makeMastery('K', { status: 'learning', totalAttempts: 5, sessionCount: 1 })],
      ['M', makeMastery('M', { status: 'learning', totalAttempts: 4, sessionCount: 1 })]
    ]);

    const { body } = render(CoursePath, {
      props: {
        currentStep: 1,
        unlockedStep: 1,
        masteryMap: partial,
        current: emptyCurrent,
        onSelectStep: () => {}
      }
    });

    expect(body).not.toContain('<details');
    expect(body).toContain('Course progress');
    expect(body).toContain('1 of 39 lessons unlocked');
    expect(body).toContain('Stage 1 · 6 characters');
    expect(body).toContain('Stage 2 · 12 characters');
    expect(body).toContain('Stage 7 · 40 characters');

    const nodeSteps = [...body.matchAll(/data-step="(\d+)"/g)].map((match) => Number(match[1]));
    expect(nodeSteps).toEqual(Array.from({ length: LESSONS.length }, (_, i) => i + 1));

    expect(body).toContain('data-step="1" data-state="current"');
    expect(body).toContain('aria-current="step"');
    expect(body).toContain('progress-ring-arc');
    expect(body).toContain('K M');
    expect(body).toContain('data-step="2" data-state="next"');
    expect(body).toContain('data-step="14" data-state="locked"');
    expect(body).toContain('data-tier="breather"');
    expect(body).toContain('data-tier="standard"');
    expect(body).toContain('data-tier="ridge"');
    expect(body).toContain('ridge-ring');
    expect(body).toContain('data-label-side="left"');
    expect(body).toContain('data-label-side="right"');
    expect(body).toContain('aria-label="Lesson 1: K, M, Current lesson"');
    expect(body).toContain('aria-label="Lesson 2: Adds R, Locked"');
    expect(body).toContain('aria-label="Lesson 14: Adds J, Locked"');
    expect(body).toContain('spline-segment is-frontier');
    expect(body).toContain('spline-segment is-locked');
  });

  it('renders completed solid trail, checkmark badges, active progress ring, and locked trail on Lesson 12', () => {
    const masteredChars = LESSONS.slice(0, 11).join('').split('');
    const masteryMap = new Map(masteredChars.map((ch) => [ch, makeMastery(ch)]));
    masteryMap.set(
      '.',
      makeMastery('.', { status: 'learning', totalAttempts: 6, sessionCount: 1 })
    );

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
    expect(body).toContain('data-step="12" data-state="current"');
    expect(body).toContain('data-step="13" data-state="next"');
    expect(body).toContain('data-step="14" data-state="locked"');
    expect(body).toContain('ridge-ring is-accent');
    expect(body).toContain('node-rim-badge is-stable');
    expect(body).toContain('spline-segment is-completed');
    expect(body).toContain('spline-segment is-frontier');
    expect(body).toContain('progress-ring-arc');
  });

  it('shows all 39 lessons unlocked on course completion', () => {
    const allChars = LESSONS.join('').split('');
    const masteryMap = new Map(allChars.map((ch) => [ch, makeMastery(ch)]));

    const { body } = render(CoursePath, {
      props: {
        currentStep: 39,
        unlockedStep: 39,
        masteryMap,
        courseComplete: true,
        current: emptyCurrent,
        onSelectStep: () => {}
      }
    });

    expect(body).toContain('39 of 39 lessons unlocked');
    expect(body).not.toContain('data-state="locked"');
    expect(body).not.toContain('data-state="next"');
    expect(body).toContain('data-step="39" data-state="current"');
    expect(body).toContain('data-progress="100"');
  });
});
