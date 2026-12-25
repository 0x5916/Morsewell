import * as m from '#lib/paraglide/messages.js';
import {
  learningRecommendationHref,
  returnScreeningTargets,
  type LearningCharacter
} from '#lib/data/learning-snapshot.ts';
import type { ConfusionPair } from '#lib/training/v2/types.ts';
import type { SessionCheckpoint } from '#lib/data/session-checkpoints.ts';
import { getLessonCharacterSet, LESSONS } from '#lib/training/sequence.ts';
import { DEFAULT_LESSON_PLAN_CONFIG } from '#lib/training/v2/lesson-builder.ts';
import type { Recommendation } from '#lib/training/learning-policy/recommendation.ts';
import {
  recommendationHint,
  savedSessionAction,
  isOptionalCheck,
  guidedRepeatHint,
  recommendationTitle
} from '#lib/components/learning/recommendation-copy.ts';
import { isRecommendationLessonLocked } from '#lib/training/v2/lesson-access.ts';
import { isHistoryReady, type HistoryStatus } from '#lib/learning-history-status.ts';

interface HomeLessonLink {
  title: string;
  hint: string;
  path: string;
}

interface HomeLessonInput {
  dashboard: {
    returning: boolean;
    savedSession?: SessionCheckpoint | null;
    summary?: { confusionPairs: ConfusionPair[] };
    unfinishedSession: { step: number } | null;
    guidance: {
      courseComplete: boolean;
      currentStep: number;
      unlockedStep: number;
      reviewChars: string[];
    };
  } | null;
  snapshot: {
    knownCharacters: string[];
    characters: readonly Pick<LearningCharacter, 'character' | 'proficiency' | 'lastAssessedAt'>[];
    coverage: 'complete' | 'local-only' | 'partial';
    historyStatus: HistoryStatus;
    profile: { charWpm: number };
    recommendation: { primary: Recommendation };
  } | null;
  recentReview: boolean;
  /** Initialization failed: show accurate recovery instead of a loading title. */
  historyFailed?: boolean;
}

/** Pick the strongest truthful next action for the returning Home dashboard. */
export function homeLessonLink({
  dashboard,
  snapshot,
  recentReview,
  historyFailed = false
}: HomeLessonInput): HomeLessonLink {
  const title = m.nav_learn();
  const path = '/morse/learn';
  if (!dashboard) {
    if (historyFailed)
      return {
        title: m.learning_history_unavailable_title(),
        hint: m.learning_history_unavailable(),
        path: '/settings#learning-evidence'
      };
    return { title, hint: '', path };
  }

  if (dashboard.savedSession) return savedSessionAction(dashboard.savedSession);
  const unfinished = dashboard.unfinishedSession;
  if (!unfinished && historyFailed)
    return {
      title: m.learning_history_unavailable_title(),
      hint: m.learning_history_unavailable(),
      path: '/settings#learning-evidence'
    };
  if (!unfinished && !snapshot)
    // The learning projection is still initializing. Do not present a
    // dashboard-only guidance action as if it were the current recommendation.
    return { title: m.learning_history_loading(), hint: '', path };
  if (!unfinished && snapshot?.historyStatus === 'initializing')
    return { title: m.learning_history_loading(), hint: '', path };
  if (!unfinished && snapshot?.historyStatus === 'unavailable')
    return {
      title: m.learning_history_unavailable_title(),
      hint: m.learning_history_unavailable(),
      path: '/settings#learning-evidence'
    };
  if (
    !unfinished &&
    snapshot &&
    (isHistoryReady(snapshot.historyStatus) || snapshot.historyStatus === 'incomplete') &&
    snapshot.knownCharacters.length >= 2
  ) {
    const primary = snapshot.recommendation.primary;
    if (
      !isOptionalCheck(primary) &&
      !isRecommendationLessonLocked(primary, dashboard.guidance.unlockedStep)
    ) {
      const destination = learningRecommendationHref(primary, snapshot.knownCharacters);
      if (destination.includes('check='))
        return {
          title: m.check_begin_explicit(),
          hint: m.check_home_hint({ characters: primary.targets.join(', ') }),
          path: destination
        };
      return {
        title: recommendationTitle(primary),
        hint:
          snapshot.coverage === 'partial'
            ? m.learning_coverage_partial()
            : recommendationHint(primary, snapshot.profile.charWpm),
        path: destination
      };
    }
  }
  if (
    dashboard.returning &&
    !unfinished &&
    !recentReview &&
    snapshot &&
    isHistoryReady(snapshot.historyStatus) &&
    returnScreeningTargets(snapshot, null)?.length
  )
    return {
      title: m.review_return_title(),
      hint: m.review_return_hint(),
      path: '/morse/learn/session?review=return'
    };
  if (dashboard.guidance.courseComplete && !unfinished)
    return { title, hint: m.learn_complete_title(), path };

  const { currentStep, reviewChars } = dashboard.guidance;
  const step = unfinished?.step ?? currentStep;
  const characters = (LESSONS[step - 1] ?? '').split('').join(', ');
  return {
    title: unfinished
      ? m.home_lesson_title({ step, characters })
      : m.home_start_lesson_title({ step, characters }),
    hint: unfinished
      ? m.home_unfinished_hint()
      : guidedRepeatHint(dashboard.summary?.confusionPairs ?? [], step) ||
        (reviewChars.length ? m.learn_review_title({ characters: reviewChars.join(', ') }) : ''),
    path: unfinished ? path : `${path}/session?step=${step}`
  };
}

export interface HomeHeroView {
  glyph: string | null;
  icon: 'radio' | 'dumbbell' | 'check';
  heading: string;
  subtitle: string;
  ctaLabel: string;
  path: string;
  showPlayIcon: boolean;
}

function guidedLessonMeta(step: number, characters: string): string {
  const { charWpm, effWpm } = DEFAULT_LESSON_PLAN_CONFIG;
  const total = LESSONS.length;
  if (step <= 1) {
    return m.home_hero_meta_lesson_one({
      step: 1,
      total,
      characters: characters.split('').join(', '),
      charWpm,
      effWpm
    });
  }
  const practiced = getLessonCharacterSet(step - 1);
  if (practiced.length <= 4) {
    return m.home_hero_meta_adds({
      step,
      total,
      added: characters,
      practiced: practiced.join(', '),
      charWpm,
      effWpm
    });
  }
  return m.home_hero_meta_adds_count({
    step,
    total,
    added: characters,
    count: getLessonCharacterSet(step).length,
    charWpm,
    effWpm
  });
}

/** Build the calm, non-stuttering Home hero view model from the truthful recommendation. */
export function homeHeroView(input: HomeLessonInput): HomeHeroView {
  const link = homeLessonLink(input);
  const { dashboard } = input;

  if (dashboard?.savedSession) {
    const saved = dashboard.savedSession;
    if (saved.kind === 'copy') {
      return {
        glyph: null,
        icon: 'dumbbell',
        heading: m.practice_passage(),
        subtitle: m.practice_resume_hint(),
        ctaLabel: link.title,
        path: link.path,
        showPlayIcon: true
      };
    }
    if (saved.mixed) {
      const targets = saved.mixed.plan?.targets;
      return {
        glyph: Array.isArray(targets) && targets.length <= 2 ? targets.join('') : null,
        icon: 'radio',
        heading: Array.isArray(targets)
          ? m.mixed_targets({ characters: targets.join(', ') })
          : m.mixed_title(),
        subtitle: link.hint,
        ctaLabel: link.title,
        path: link.path,
        showPlayIcon: true
      };
    }
    if (saved.review) {
      return {
        glyph: null,
        icon: 'radio',
        heading:
          saved.review.purpose === 'return-screening'
            ? m.review_return_title()
            : Array.isArray(saved.review.targets)
              ? m.review_title({ characters: saved.review.targets.join(', ') })
              : m.session_resume_coaching(),
        subtitle: link.hint,
        ctaLabel: link.title,
        path: link.path,
        showPlayIcon: true
      };
    }
    const step = saved.record.step;
    const chars = LESSONS[step - 1] ?? '';
    return {
      glyph: chars || null,
      icon: 'radio',
      heading: m.home_lesson_title({ step, characters: chars.split('').join(', ') }),
      subtitle: link.hint,
      ctaLabel: link.title,
      path: link.path,
      showPlayIcon: true
    };
  }

  if (dashboard?.unfinishedSession) {
    const step = dashboard.unfinishedSession.step;
    const chars = LESSONS[step - 1] ?? '';
    return {
      glyph: chars || null,
      icon: 'radio',
      heading: m.home_lesson_title({ step, characters: chars.split('').join(', ') }),
      subtitle: link.hint,
      ctaLabel: m.learn_review_action({ step }),
      path: link.path,
      showPlayIcon: true
    };
  }

  const stepMatch = /^\/morse\/learn\/session\?step=(\d+)$/.exec(link.path);
  if (stepMatch) {
    const step = Number(stepMatch[1]);
    const chars = LESSONS[step - 1] ?? '';
    return {
      glyph: chars || null,
      icon: 'radio',
      heading: m.home_lesson_title({ step, characters: chars.split('').join(', ') }),
      subtitle: link.hint || guidedLessonMeta(step, chars),
      ctaLabel: m.learn_start_action({ step }),
      path: link.path,
      showPlayIcon: true
    };
  }

  if (dashboard?.guidance.courseComplete && link.path === '/morse/learn') {
    return {
      glyph: null,
      icon: 'check',
      heading: m.learn_complete_title(),
      subtitle: m.learn_complete_description({ count: LESSONS.join('').length }),
      ctaLabel: m.learn_complete_action(),
      path: link.path,
      showPlayIcon: true
    };
  }

  if (link.path.includes('check=')) {
    const checkParam = new URL(link.path, 'https://local.invalid').searchParams.get('check') ?? '';
    const chars = checkParam.split('').filter(Boolean);
    return {
      glyph: chars.length > 0 && chars.length <= 2 ? chars.join('') : null,
      icon: 'radio',
      heading: chars.length
        ? m.mixed_targets({ characters: chars.join(', ') })
        : m.mixed_title(),
      subtitle: link.hint,
      ctaLabel: link.title,
      path: link.path,
      showPlayIcon: true
    };
  }

  if (link.path.startsWith('/morse/practice')) {
    return {
      glyph: null,
      icon: 'dumbbell',
      heading: link.title,
      subtitle: link.hint,
      ctaLabel: m.nav_practice(),
      path: link.path,
      showPlayIcon: true
    };
  }

  if (link.path.includes('review=return')) {
    return {
      glyph: null,
      icon: 'radio',
      heading: link.title,
      subtitle: link.hint,
      ctaLabel: m.review_start(),
      path: link.path,
      showPlayIcon: true
    };
  }

  if (link.path.startsWith('/settings')) {
    return {
      glyph: null,
      icon: 'radio',
      heading: link.title,
      subtitle: link.hint,
      ctaLabel: m.learning_history_retry(),
      path: link.path,
      showPlayIcon: false
    };
  }

  return {
    glyph: null,
    icon: 'radio',
    heading: link.title,
    subtitle: link.hint,
    ctaLabel: m.nav_learn(),
    path: link.path,
    showPlayIcon: false
  };
}
