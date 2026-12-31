/** Pure snapshot types, wire codecs, and recommendation/screening helpers. */
import type { EvidenceRecord } from './learning-evidence-model';
import type { LearningHistoryEntry } from './learning-history';
import { deliveryValidity, exposureBeforeProbe, wireBounds } from '../learning-evidence/exposure';
import { LESSONS } from '../training/sequence';
import { profileKey } from '../training/learning-policy/assessment';
import type { CharacterEvidence } from '../training/learning-policy/evidence';
import type { ConfusionFinding } from '../training/learning-policy/confusion';
import { canonical, LEARNING_POLICY as P, timestamp } from '../training/learning-policy/policy';
import {
  isHistoryReady,
  type HistoryCompleteness,
  type HistoryStatus
} from '../learning-history-status';
import type { ReviewReadiness, ReviewState } from '../training/learning-policy/review';
import type { recommendNext, Recommendation } from '../training/learning-policy/recommendation';
import type {
  Attainment,
  CheckPlan,
  Counts,
  EvaluatedCheck,
  GoalProfile,
  Observation
} from '../training/learning-policy/types';

export const DEFAULT_LEARNING_CHAR_WPM = 20;

export interface LearningCharacter {
  character: string;
  exposure: 'recorded' | 'unknown';
  /** Guided progress can exist before a scored check or milestone. */
  hasGuidedRecord: boolean;
  current: CharacterEvidence['current'] & { counts: Counts | null };
  proficiency: Attainment | null;
  retention: Attainment | null;
  review: ReviewReadiness | null;
  reviewState: ReviewState | null;
  lastAssessedAt: string | null;
  evidence: CharacterEvidence;
}

/**
 * A projection whose history readiness is resolved. Action-bearing consumers
 * (recommendations, screening targets, unlock decisions) must narrow to this
 * type instead of treating an unresolved projection as authoritative.
 */
export type AuthoritativeLearningSnapshot = LearningSnapshot & {
  historyStatus: 'ready' | 'local-only';
};

export function isAuthoritativeLearningSnapshot(
  snapshot: LearningSnapshot | null | undefined
): snapshot is AuthoritativeLearningSnapshot {
  return Boolean(snapshot && isHistoryReady(snapshot.historyStatus));
}

export interface LearningSnapshot {
  ownerKey: string;
  profile: GoalProfile;
  profileKey: string;
  /** Content completeness of the local ledger, independent of sync activity. */
  historyCompleteness: HistoryCompleteness;
  /** Render-visible readiness; only `incomplete`/`unavailable` are recovery. */
  historyStatus: HistoryStatus;
  /** Policy coverage derived from completeness; never from sync activity. */
  coverage: 'complete' | 'local-only' | 'partial';
  knownCharacters: string[];
  /** Persisted revision of projected evidence content at projection time. */
  evidenceRevision?: number;
  /** Persisted revision of projected training content at projection time. */
  trainingRevision?: number;
  /** Attempt rows behind `knownCharacters` at projection time. */
  trainingAttemptCount?: number;
  /** Persisted completeness facts at projection time (wake verification). */
  evidenceRecordCount?: number;
  evidenceCompletedRecordCount?: number | null;
  evidenceCompletedAt?: string | null;
  hasProspectiveEvidence: boolean;
  hasMixedCheckHistory: boolean;
  characters: LearningCharacter[];
  checks: EvaluatedCheck[];
  history: LearningHistoryEntry[];
  recommendation: ReturnType<typeof recommendNext>;
  frontierStep: number;
  courseComplete: boolean;
  confusions: readonly ConfusionFinding[];
  issues: string[];
}

export interface LearningSnapshotOptions {
  ownerKey: string;
  nowIso?: string;
  profile?: GoalProfile;
  coverage?: LearningSnapshot['coverage'];
  historyCompleteness?: HistoryCompleteness;
  historyStatus?: HistoryStatus;
  records?: readonly EvidenceRecord[];
  knownCharacters?: readonly string[];
  evidenceRevision?: number;
  trainingRevision?: number;
  trainingAttemptCount?: number;
  evidenceRecordCount?: number;
  evidenceCompletedRecordCount?: number | null;
  evidenceCompletedAt?: string | null;
  /** Terminal local rejections stay in the ledger but must not project claims. */
  excludedRecordIds?: readonly string[];
}

export const wireStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export const wireText = (value: unknown): string => (typeof value === 'string' ? value : '');

export const wireObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function createLearningProfile(charWpm = DEFAULT_LEARNING_CHAR_WPM): GoalProfile {
  return {
    id: `single-character-clean-open-${charWpm}`,
    task: 'single-character',
    charWpm,
    audioCondition: 'clean',
    responseSupport: 'open'
  };
}

export function profileFromWire(value: unknown): GoalProfile | null {
  const profile = wireObject(value);
  if (
    !wireText(profile.id) ||
    profile.task !== 'single-character' ||
    profile.audio_condition !== 'clean' ||
    profile.response_support !== 'open' ||
    !Number.isInteger(profile.char_wpm) ||
    Number(profile.char_wpm) < 5 ||
    Number(profile.char_wpm) > 50
  )
    return null;
  return {
    id: wireText(profile.id),
    task: 'single-character',
    charWpm: Number(profile.char_wpm),
    audioCondition: 'clean',
    responseSupport: 'open'
  };
}

export function checkPlanFromWire(record: EvidenceRecord, ownerKey: string): CheckPlan | null {
  const profile = profileFromWire(record.profile);
  if (
    record.kind !== 'plan' ||
    record.purpose !== 'mixed-check' ||
    !profile ||
    !wireText(record.session_id) ||
    !Array.isArray(record.prompts)
  )
    return null;
  return {
    purpose: 'mixed-check',
    id: wireText(record.session_id),
    ownerKey,
    policyVersion: record.policy_version,
    profile,
    startedAt: wireText(record.started_at),
    targets: wireStrings(record.targets),
    introducedCharacters: wireStrings(record.introduced_characters),
    prompts: record.prompts.map((value) => {
      const prompt = wireObject(value);
      return {
        id: wireText(prompt.id),
        character: wireText(prompt.character),
        role: prompt.role as 'target' | 'anchor'
      };
    }),
    freshOrder: record.fresh_order === true,
    feedback: record.feedback as 'after-check',
    reviewCycleIds: wireObject(record.review_cycle_ids) as Record<string, string>
  };
}

/**
 * One evaluation path for local finalization, Results, Progress and Home.
 * Delivery validity follows the guard/closure pair; the raw observation flag is
 * only an interruption marker after a recorded, completed delivery.
 */
export function observationsForCheck(
  records: readonly EvidenceRecord[],
  plan: CheckPlan,
  ownerKey: string
): Observation[] {
  return records
    .filter((record) => record.kind === 'observation' && record.session_id === plan.id)
    .map((record) => {
      const observation = observationFromWire(record, ownerKey);
      const character = plan.prompts.find(
        (prompt) => prompt.id === observation.promptId
      )?.character;
      return {
        ...observation,
        audioValid: character ? deliveryValidity(records, observation, character) : null,
        priorExposure:
          character && observation.firstPresentedAt
            ? exposureBeforeProbe(
                records,
                character,
                observation.presentationId,
                observation.firstPresentedAt
              )
            : null
      };
    });
}

export function observationFromWire(record: EvidenceRecord, ownerKey: string): Observation {
  const nullableText = (value: unknown) => (typeof value === 'string' ? value : null);
  const nullableBoolean = (value: unknown) => (typeof value === 'boolean' ? value : null);
  return {
    id: record.id,
    ownerKey,
    checkId: wireText(record.session_id),
    promptId: wireText(record.prompt_id),
    presentationId: wireText(record.presentation_id),
    firstResponse: nullableText(record.first_response),
    finalResponse: nullableText(record.final_response),
    skipped: record.skipped as boolean,
    replayCountBeforeResponse:
      typeof record.replay_count_before_response === 'number'
        ? record.replay_count_before_response
        : null,
    helpBeforeResponse: nullableBoolean(record.help_before_response),
    audioValid: nullableBoolean(record.audio_valid),
    interruptionInvalidated: nullableBoolean(record.interruption_invalidated),
    responseInterface: record.response_interface as Observation['responseInterface'],
    firstPresentedAt: wireBounds(record.first_presented_at),
    priorExposure: wireBounds(record.prior_exposure)
  };
}

export function claimsFromWire(records: readonly EvidenceRecord[], ownerKey: string): Attainment[] {
  const corrections = new Map<string, EvidenceRecord>();
  for (const record of records)
    if (record.kind === 'milestone-correction')
      corrections.set(wireText(record.milestone_id), record);
  return records.flatMap((record) => {
    if (record.kind !== 'milestone') return [];
    const profile = profileFromWire(record.profile),
      character = wireText(record.character),
      kind = record.milestone_kind;
    if (
      !profile ||
      !LESSONS.join('').includes(character) ||
      character.length !== 1 ||
      !['proficiency', 'retention'].includes(wireText(kind)) ||
      !Number.isFinite(timestamp(wireText(record.awarded_at)))
    )
      return [];
    const scope = profileKey(profile),
      key = canonical([ownerKey, scope, character, kind, P.version]),
      checkIds = wireStrings(record.check_ids),
      correction = corrections.get(record.id);
    return [
      {
        claimId: record.id,
        key,
        basisKey: canonical([key, ...checkIds]),
        ownerKey,
        profileKey: scope,
        policyVersion: record.policy_version,
        character,
        kind: kind as Attainment['kind'],
        awardedAt: wireText(record.awarded_at),
        checkIds,
        status:
          correction?.status === 'unverified'
            ? 'unverified'
            : correction?.status === 'superseded'
              ? 'superseded'
              : 'verified'
      } satisfies Attainment
    ];
  });
}

/**
 * Return screening uses only previously attained characters in the current
 * owner/profile scope, oldest compatible assessment first. An explicit target
 * list must match that evidence. The legacy no-target entry resolves to the
 * same attained set; recorded exposure alone cannot supply screening evidence.
 */
export function returnScreeningTargets(
  snapshot: {
    characters: readonly Pick<LearningCharacter, 'character' | 'proficiency' | 'lastAssessedAt'>[];
    knownCharacters: readonly string[];
  },
  requested: readonly string[] | null
): string[] | null {
  const known = new Set(snapshot.knownCharacters);
  const attained = snapshot.characters
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.proficiency !== null && known.has(item.character))
    .sort(
      (a, b) =>
        (a.item.lastAssessedAt ? timestamp(a.item.lastAssessedAt) : -Infinity) -
          (b.item.lastAssessedAt ? timestamp(b.item.lastAssessedAt) : -Infinity) ||
        a.index - b.index
    )
    .map(({ item }) => item.character);
  if (requested !== null) {
    if (
      !requested.length ||
      requested.length > 8 ||
      new Set(requested).size !== requested.length ||
      requested.some((character) => !known.has(character) || !attained.includes(character))
    )
      return null;
    return [...requested];
  }
  return attained.slice(0, 8);
}

export function learningRecommendationHref(
  recommendation: Recommendation,
  knownCharacters: readonly string[] = []
): string {
  const targets = [...recommendation.targets];
  if (recommendation.reason === 'load-history') return '/settings#learning-evidence';
  if (recommendation.reason === 'new-lesson')
    return `/morse/learn/session?step=${recommendation.lesson ?? 1}`;
  if (recommendation.reason === 'return-screening') {
    const screening = targets.slice(0, 8);
    return screening.length
      ? `/morse/learn/session?review=return&targets=${encodeURIComponent(screening.join(''))}`
      : '/morse/learn/session?review=return';
  }
  if (recommendation.reason === 'repair') {
    if (targets.length < 2) {
      const partner = knownCharacters.find((c) => !targets.includes(c));
      if (partner) targets.push(partner);
    }
    if (targets.length >= 2)
      return `/morse/learn/session?review=${encodeURIComponent(targets.slice(0, 2).join(''))}`;
  }
  if (['calibrate', 'check-current', 'due-check', 'repair'].includes(recommendation.reason))
    return targets.length
      ? `/morse/learn/session?check=${encodeURIComponent(targets.slice(0, 2).join(''))}`
      : '/morse/learn';
  if (recommendation.reason === 'contextual-practice') return '/morse/practice';
  if (recommendation.reason === 'rest-or-adjust') return '/settings';
  return '/morse/learn';
}
