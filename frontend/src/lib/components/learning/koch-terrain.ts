/**
 * Deterministic, zero-dependency, SSR-safe Koch curriculum terrain & difficulty model.
 *
 * Scores every lesson (1–39) purely from the fixed Koch sequence and internal Morse
 * element timing/acoustic similarity. Visual Morse dots and dashes are used strictly
 * internally for signal analysis and are never exposed for UI rendering.
 */

import { LESSONS, MORSE } from '../../training/sequence';

export type KochTerrainTier = 'breather' | 'standard' | 'ridge';

export type KochTerrainHintKind =
  'first-punctuation' | 'first-digit' | 'longer-rhythm' | 'similar-rhythm';

export interface KochTerrainHint {
  kind: KochTerrainHintKind;
  similarChar?: string;
}

export interface KochLessonTerrain {
  step: number;
  chars: string;
  /** Cumulative terrain elevation in [0, 1] with genuine valleys on breather steps. */
  elevation: number;
  /** Normalized per-lesson climb difficulty in [0, 1]. */
  climbScore: number;
  tier: KochTerrainTier;
  /** Internal dit/dah ratio balance in [-1, +1] (-1 = all dits, +1 = all dahs). */
  ditDahBalance: number;
  /** Closest acoustically confusable already-unlocked character, when similarity is high. */
  closestConfusableChar?: string;
  /** Structured audio-first context for the Lesson Cockpit on ridge climbs. */
  terrainHint?: KochTerrainHint;
}

const PUNCTUATION_SET = new Set(['.', ',', '/', '?']);
const DIGIT_SET = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function patternUnits(pattern: string): number {
  let units = 0;
  for (let i = 0; i < pattern.length; i++) {
    units += pattern[i] === '-' ? 3 : 1;
    if (i > 0) units += 1;
  }
  return units;
}

function transitionRatio(pattern: string): number {
  if (pattern.length <= 1) return 0;
  let changes = 0;
  for (let i = 1; i < pattern.length; i++) {
    if (pattern[i] !== pattern[i - 1]) changes++;
  }
  return changes / (pattern.length - 1);
}

function ditRatio(pattern: string): number {
  if (pattern.length === 0) return 0.5;
  let dits = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '.') dits++;
  }
  return dits / pattern.length;
}

function patternBalance(pattern: string): number {
  if (pattern.length === 0) return 0;
  let score = 0;
  for (let i = 0; i < pattern.length; i++) {
    score += pattern[i] === '-' ? 1 : -1;
  }
  return score / pattern.length;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n];
}

function sharedPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let k = 0;
  while (k < limit && a[k] === b[k]) k++;
  return k;
}

function sharedSuffixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let k = 0;
  while (k < limit && a[a.length - 1 - k] === b[b.length - 1 - k]) k++;
  return k;
}

/**
 * Acoustic similarity in [0, 1] between two Morse patterns.
 * Emphasizes shared prefixes and edit proximity because ear confusion peaks when
 * two characters sound identical until their final element.
 */
function acousticSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;

  const editSim = 1 - levenshtein(a, b) / maxLen;
  const prefix = sharedPrefixLength(a, b);
  const suffix = sharedSuffixLength(a, b);
  const prefixSim = prefix / maxLen;
  const suffixSim = suffix / maxLen;
  const ratioSim = 1 - Math.abs(ditRatio(a) - ditRatio(b));

  let sim = 0.42 * editSim + 0.34 * prefixSim + 0.12 * suffixSim + 0.12 * ratioSim;

  // Characters identical up to their last element (e.g., S/U, M/O, S/H, H/5, B/6)
  // create sharp ear-confusion jumps in Koch copy.
  if (maxLen >= 3 && prefix >= maxLen - 1) {
    sim += 0.16;
  }

  return clamp(sim, 0, 1);
}

function rhythmicComplexity(chars: string): number {
  const list = [...chars];
  if (list.length === 0) return 0;

  let sum = 0;
  for (const ch of list) {
    const pattern = MORSE[ch] ?? '';
    const len = pattern.length;
    const baseByLen =
      len <= 1
        ? 0.06
        : len === 2
          ? 0.15
          : len === 3
            ? 0.36
            : len === 4
              ? 0.52
              : len === 5
                ? 0.76
                : 0.88;
    const unitsBonus = 0.1 * Math.min(1, patternUnits(pattern) / 19);
    const altBonus = len >= 4 ? 0.04 * transitionRatio(pattern) : 0;
    sum += baseByLen + unitsBonus + altBonus;
  }

  const avg = sum / list.length;
  // Lesson 1 introduces two characters together at the trailhead.
  return clamp(avg + (list.length > 1 ? 0.08 : 0), 0, 1);
}

function buildKochTerrain(): readonly KochLessonTerrain[] {
  const results: KochLessonTerrain[] = [];
  const unlockedChars: string[] = [];
  let seenPunctuation = false;
  let seenDigit = false;

  for (let idx = 0; idx < LESSONS.length; idx++) {
    const step = idx + 1;
    const chars = LESSONS[idx];
    const charList = [...chars];
    const singleChar = charList.length === 1 ? charList[0] : null;
    const singlePattern = singleChar ? (MORSE[singleChar] ?? '') : '';

    const isPunctuation = singleChar !== null && PUNCTUATION_SET.has(singleChar);
    const isDigit = singleChar !== null && DIGIT_SET.has(singleChar);
    const isFirstPunctuation = isPunctuation && !seenPunctuation;
    const isFirstDigit = isDigit && !seenDigit;
    if (isPunctuation) seenPunctuation = true;
    if (isDigit) seenDigit = true;

    const rhythm = rhythmicComplexity(chars);

    let maxSim = 0;
    let closestChar: string | undefined;
    let closeNeighbors = 0;

    if (singleChar && unlockedChars.length > 0) {
      for (const prev of unlockedChars) {
        const prevPattern = MORSE[prev] ?? '';
        const sim = acousticSimilarity(singlePattern, prevPattern);
        if (sim >= 0.88) closeNeighbors++;
        if (sim > maxSim) {
          maxSim = sim;
          closestChar = prev;
        }
      }
    }

    const isShortBreather = singleChar !== null && singlePattern.length <= 2;
    let collision = 0;
    if (singleChar && unlockedChars.length > 0) {
      if (isShortBreather) {
        // 1–2 element atoms (E, T, A, N, I) are crisp rhythmic breathers.
        collision = maxSim * 0.2;
      } else {
        const baseCollision = clamp((maxSim - 0.35) / 0.65, 0, 0.78);
        const crowdBonus = Math.min(0.22, Math.max(0, closeNeighbors - 1) * 0.22);
        collision = clamp(baseCollision + crowdBonus, 0, 1);
      }
    }

    const milestoneBonus =
      isFirstPunctuation || isFirstDigit ? 0.14 : isPunctuation ? 0.06 : isDigit ? 0.03 : 0;

    const climbScore = clamp(rhythm * 0.62 + collision * 0.34 + milestoneBonus, 0, 1);

    const tier: KochTerrainTier = isShortBreather
      ? 'breather'
      : climbScore >= 0.68
        ? 'ridge'
        : 'standard';

    // Gentle cumulative altitude climb from Stage 1 to Stage 7, modulated by
    // genuine valley dips on breather lessons and peaks on ridge lessons.
    const progress = idx / Math.max(1, LESSONS.length - 1);
    const baseAltitude = 0.14 + progress * 0.56;
    const relief = tier === 'breather' ? -0.17 : (climbScore - 0.35) * 0.44;
    const elevation = clamp(baseAltitude + relief, 0.05, 0.98);

    // Average dit/dah balance in [-1, +1].
    const balanceSum = charList.reduce((acc, ch) => acc + patternBalance(MORSE[ch] ?? ''), 0);
    const ditDahBalance = clamp(balanceSum / Math.max(1, charList.length), -1, 1);

    const closestConfusableChar =
      !isShortBreather && closestChar && maxSim >= 0.68 ? closestChar : undefined;

    let terrainHint: KochTerrainHint | undefined;
    if (isFirstPunctuation) {
      terrainHint = { kind: 'first-punctuation' };
    } else if (isFirstDigit) {
      terrainHint = { kind: 'first-digit' };
    } else if (tier === 'ridge') {
      if (closestChar && maxSim >= 0.78) {
        terrainHint = { kind: 'similar-rhythm', similarChar: closestChar };
      } else {
        terrainHint = { kind: 'longer-rhythm' };
      }
    }

    results.push({
      step,
      chars,
      elevation: round3(elevation),
      climbScore: round3(climbScore),
      tier,
      ditDahBalance: round3(ditDahBalance),
      closestConfusableChar,
      terrainHint
    });

    unlockedChars.push(...charList);
  }

  return results;
}

export const KOCH_TERRAIN: readonly KochLessonTerrain[] = buildKochTerrain();

export function getKochLessonTerrain(step: number): KochLessonTerrain {
  const index = clamp(Math.floor(step) - 1, 0, KOCH_TERRAIN.length - 1);
  return KOCH_TERRAIN[index];
}
