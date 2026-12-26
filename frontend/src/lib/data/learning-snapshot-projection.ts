/** Pure owner-scoped prospective snapshot projection and aggregation. */
import type { EvidenceRecord } from './learning-evidence-model';
import { learningHistory, terminalManifestMatches } from './learning-history';
import {
  checkPlanFromWire,
  claimsFromWire,
  createLearningProfile,
  observationsForCheck,
  profileFromWire,
  wireStrings,
  wireText,
  type LearningSnapshot,
  type LearningSnapshotOptions
} from './learning-snapshot-codec';
import { deliveryValidity, priorExposure } from '../learning-evidence/exposure';
import { LESSONS } from '../training/sequence';
import { evaluateCheck, profileKey } from '../training/learning-policy/assessment';
import {
  projectCharacterEvidence,
  type CharacterEvidence
} from '../training/learning-policy/evidence';
import { detectConfusions } from '../training/learning-policy/confusion';
import { canonical, LEARNING_POLICY as P, timestamp } from '../training/learning-policy/policy';
import {
  coverageForCompleteness,
  defaultHistoryStatus,
  type HistoryCompleteness,
  type HistoryStatus
} from '../learning-history-status';
import {
  initializeReview,
  reconcileReview,
  reviewReadiness,
  type ReviewReadiness,
  type ReviewState
} from '../training/learning-policy/review';
import { recommendNext } from '../training/learning-policy/recommendation';
import type { Attainment, EvaluatedCheck } from '../training/learning-policy/types';

function selectedAward(evidence: CharacterEvidence, kind: Attainment['kind']): Attainment | null {
  const invalid = (award: Attainment) =>
    evidence.revalidation.some(
      (c) =>
        c.reason === 'invalid-witness' &&
        (c.claimId
          ? c.claimId === award.claimId
          : c.awardKey === award.key && canonical(c.checkIds) === canonical(award.checkIds))
    );
  return (
    [...evidence.historical, ...evidence.candidates]
      .filter(
        (award) =>
          award.kind === kind &&
          award.policyVersion === P.version &&
          award.status !== 'unverified' &&
          award.status !== 'superseded' &&
          !invalid(award)
      )
      .sort(
        (a, b) =>
          timestamp(a.awardedAt) - timestamp(b.awardedAt) ||
          Number(a.status === 'provisional') - Number(b.status === 'provisional')
      )[0] ?? null
  );
}

/**
 * Unknown runtime state is not incompleteness: without persisted metadata a
 * projection is only `partial` when the caller explicitly says so. Account
 * projections with no metadata stay `unknown` (initializing) so a pure caller
 * can never mistake "not read yet" for confirmed completeness.
 */
export function inferHistoryCompleteness(
  ownerKey: string,
  options: Pick<LearningSnapshotOptions, 'historyCompleteness' | 'coverage'>
): HistoryCompleteness {
  return (
    options.historyCompleteness ??
    (options.coverage
      ? options.coverage === 'partial'
        ? 'partial'
        : options.coverage === 'local-only'
          ? 'local'
          : 'complete'
      : !ownerKey.startsWith('account:')
        ? 'local'
        : 'unknown')
  );
}

export function inferHistoryStatus(
  ownerKey: string,
  historyCompleteness: HistoryCompleteness,
  options: Pick<LearningSnapshotOptions, 'historyStatus' | 'coverage'>
): HistoryStatus {
  return (
    options.historyStatus ??
    (options.coverage === 'partial'
      ? 'incomplete'
      : defaultHistoryStatus(ownerKey, historyCompleteness))
  );
}

export function projectLearningSnapshot(
  sourceRecords: readonly EvidenceRecord[],
  options: LearningSnapshotOptions
): LearningSnapshot {
  const nowIso = options.nowIso ?? new Date().toISOString(),
    now = timestamp(nowIso),
    profile = options.profile ?? createLearningProfile(),
    scope = profileKey(profile),
    historyCompleteness = inferHistoryCompleteness(options.ownerKey, options),
    coverage = options.coverage ?? coverageForCompleteness(options.ownerKey, historyCompleteness),
    historyStatus = inferHistoryStatus(options.ownerKey, historyCompleteness, options);
  const excluded = new Set(options.excludedRecordIds ?? []),
    records = excluded.size
      ? sourceRecords.filter((record) => !excluded.has(record.id))
      : sourceRecords;
  const checks: EvaluatedCheck[] = [],
    issues: string[] = [];
  for (const record of records) {
    const plan = checkPlanFromWire(record, options.ownerKey);
    if (!plan) continue;
    const observations = observationsForCheck(records, plan, options.ownerKey);
    const terminal = records.find((r) => r.kind === 'terminal' && r.session_id === plan.id);
    const check = evaluateCheck(
      plan,
      observations,
      terminal?.status === 'completed' ? wireText(terminal.ended_at) : null
    );
    // A terminal manifest must match the complete observation set before certification.
    if (
      terminal?.status === 'completed' &&
      !terminalManifestMatches(
        terminal.observation_ids,
        observations.map((observation) => observation.id)
      )
    ) {
      checks.push({
        ...check,
        complete: false,
        issues: [...check.issues, 'terminal-manifest-mismatch']
      });
      issues.push(`terminal-manifest-mismatch:${plan.id}`);
    } else checks.push(check);
  }
  // Separate exposure tracking (`seen`, all audio modes for the 20h cold-gap
  // guard) from eligible check characters (`guided`, strictly guided lessons
  // and assessed sessions — never reference tones or free practice).
  const guided = new Set(options.knownCharacters ?? []);
  const seen = new Set(guided);
  for (const record of records) {
    if (record.kind !== 'exposure-open') continue;
    const inGuidedSession = ['guided', 'coaching', 'screening', 'mixed-check'].includes(
      wireText(record.source)
    );
    for (const character of wireStrings(record.characters)) {
      seen.add(character);
      if (inGuidedSession) guided.add(character);
    }
  }
  const knownCharacters = [...LESSONS.join('')].filter((character) => guided.has(character));
  const claims = claimsFromWire(records, options.ownerKey);
  const characters = [...LESSONS.join('')].map((character) => {
    const evidence = projectCharacterEvidence(checks, claims, {
      ownerKey: options.ownerKey,
      profileKey: scope,
      character,
      nowIso,
      coverage
    });
    const proficiency = selectedAward(evidence, 'proficiency'),
      retention = selectedAward(evidence, 'retention');
    const currentCheck = checks.find((c) => c.id === evidence.current.checkId),
      counts = currentCheck?.targets[character] ?? null;
    const screeningTimes = records
      .filter(
        (r) =>
          r.kind === 'plan' &&
          r.purpose === 'screening' &&
          profileFromWire(r.profile) &&
          profileKey(profileFromWire(r.profile)!) === scope
      )
      .flatMap((plan) => {
        const terminal = records.find(
          (r) =>
            r.kind === 'terminal' && r.session_id === plan.session_id && r.status === 'completed'
        );
        if (!terminal) return [];
        const promptIds = new Set(
          (plan.prompts as { id: string; character: string }[])
            .filter((p) => p.character === character)
            .map((p) => p.id)
        );
        return records
          .filter(
            (r) =>
              r.kind === 'observation' &&
              r.session_id === plan.session_id &&
              promptIds.has(wireText(r.prompt_id)) &&
              r.interruption_invalidated === false &&
              deliveryValidity(
                records,
                {
                  presentationId: wireText(r.presentation_id),
                  audioValid: typeof r.audio_valid === 'boolean' ? r.audio_valid : null
                },
                character
              ) === true
          )
          .map(() => wireText(terminal.ended_at));
      });
    const relevant = checks
      .filter(
        (c) =>
          c.profileKey === scope &&
          c.targets[character] &&
          c.completedAt &&
          timestamp(c.completedAt) <= now
      )
      .sort((a, b) => timestamp(b.completedAt!) - timestamp(a.completedAt!));
    let state: ReviewState | null = null,
      review: ReviewReadiness | null = null;
    if (proficiency) {
      const result = reconcileReview(initializeReview(proficiency), checks, nowIso);
      state = result.state;
      issues.push(...result.issues);
      review = reviewReadiness(
        state,
        { ownerKey: options.ownerKey, character, bounds: priorExposure(records, character, now) },
        nowIso
      );
    }
    return {
      character,
      exposure: seen.has(character) ? ('recorded' as const) : ('unknown' as const),
      hasGuidedRecord: guided.has(character) || !!currentCheck || evidence.historical.length > 0,
      current: { ...evidence.current, counts },
      proficiency,
      retention,
      review,
      reviewState: state,
      lastAssessedAt:
        [...screeningTimes, ...relevant.map((c) => c.completedAt!)]
          .filter((t) => Number.isFinite(timestamp(t)) && timestamp(t) <= now)
          .sort((a, b) => timestamp(b) - timestamp(a))[0] ?? null,
      evidence
    };
  });
  let attained = 0;
  for (const lesson of LESSONS) {
    if (
      ![...lesson].every(
        (character) => characters.find((c) => c.character === character)?.proficiency
      )
    )
      break;
    attained++;
  }
  const latestWholeCheck =
    checks
      .filter(
        (c) =>
          c.complete && c.profileKey === scope && c.completedAt && timestamp(c.completedAt) <= now
      )
      .sort((a, b) => timestamp(b.completedAt!) - timestamp(a.completedAt!))[0] ?? null;
  const difficult = characters.filter((c) => c.evidence.repeatedDifficulty);
  const repairRounds = difficult.map((character) => {
    const assessed = checks
      .filter(
        (c) =>
          c.complete &&
          c.profileKey === scope &&
          c.targets[character.character] &&
          c.completedAt &&
          timestamp(c.completedAt) <= now
      )
      .sort((a, b) => timestamp(a.completedAt!) - timestamp(b.completedAt!));
    let improvedAt = assessed[0]?.completedAt ?? nowIso,
      previous = assessed[0]?.targets[character.character].unassistedCorrect ?? 0;
    for (const check of assessed.slice(1)) {
      const correct = check.targets[character.character].unassistedCorrect;
      if (correct > previous) improvedAt = check.completedAt!;
      previous = correct;
    }
    return records
      .filter(
        (r) =>
          r.kind === 'plan' &&
          r.purpose === 'coaching' &&
          wireStrings(r.targets).includes(character.character)
      )
      .filter((plan) =>
        records.some(
          (r) =>
            r.kind === 'terminal' &&
            r.session_id === plan.session_id &&
            r.status === 'completed' &&
            timestamp(wireText(r.ended_at)) > timestamp(improvedAt) &&
            timestamp(wireText(r.ended_at)) <= now
        )
      ).length;
  });
  const recommendation = recommendNext({
    ownerKey: options.ownerKey,
    profileKey: scope,
    nowIso,
    coverage,
    pendingSave: false,
    interruptedSession: false,
    completedDueCheck: Boolean(
      latestWholeCheck && Object.keys(latestWholeCheck.reviewCycleIds).length
    ),
    repairRoundsSinceImprovement: Math.max(0, ...repairRounds),
    characters: characters
      .filter((c) => guided.has(c.character) || c.proficiency)
      .map((c) => ({ ...c, readiness: c.review })),
    latestWholeCheck
  });
  if (recommendation.primary.reason === 'calibrate' && knownCharacters.length >= 2)
    recommendation.primary = { ...recommendation.primary, targets: knownCharacters.slice(0, 2) };
  return {
    ownerKey: options.ownerKey,
    profile,
    profileKey: scope,
    historyCompleteness,
    historyStatus,
    coverage,
    knownCharacters,
    evidenceRevision: options.evidenceRevision ?? 0,
    trainingRevision: options.trainingRevision ?? 0,
    trainingAttemptCount: options.trainingAttemptCount ?? 0,
    evidenceRecordCount: options.evidenceRecordCount ?? 0,
    evidenceCompletedRecordCount: options.evidenceCompletedRecordCount ?? null,
    evidenceCompletedAt: options.evidenceCompletedAt ?? null,
    // Even a rejected plan or an earlier milestone rules out a first-use empty state.
    hasMixedCheckHistory: sourceRecords.some(
      (r) =>
        (r.kind === 'plan' && r.purpose === 'mixed-check') ||
        (r.kind === 'exposure-open' && r.source === 'mixed-check') ||
        r.kind === 'milestone' ||
        r.kind === 'milestone-correction'
    ),
    hasProspectiveEvidence: records.some((r) => r.kind === 'plan') || claims.length > 0,
    characters,
    checks,
    history: learningHistory(sourceRecords, {
      excludedRecordIds: excluded.size ? [...excluded] : undefined
    }),
    recommendation,
    frontierStep: Math.min(attained + 1, LESSONS.length),
    courseComplete: attained === LESSONS.length,
    confusions: detectConfusions(checks, {
      ownerKey: options.ownerKey,
      profileKey: scope,
      nowIso,
      coverage
    }),
    issues: [...issues, ...characters.flatMap((c) => c.evidence.issues)]
  };
}
