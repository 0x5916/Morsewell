/**
 * Single-layer training keyboard layout.
 *
 * The deck exposes every character in the supported Morse set at a fixed
 * position on one layer, so learners never switch between letter and number
 * layers. Rows are grouped by physical-keyboard habit: a digit strip on top,
 * the three QWERTY letter rows beneath, and one utility row for the supported
 * punctuation plus Space and Backspace.
 *
 * Character availability comes from the curriculum: a lesson-scoped exercise
 * enables only the cumulative characters taught so far, while free-practice
 * passages enable the whole supported set.
 */

import { MORSE } from '../training/sequence';

/** Every character the trainer can send and the keyboard can type. */
export const SUPPORTED_CHARACTERS: readonly string[] = Object.keys(MORSE);

/** Punctuation the trainer supports, in the order it appears on the deck. */
export const SUPPORTED_PUNCTUATION = ['.', ',', '/', '?'] as const;

export interface KeyRow {
  /** Stable row identifier used for rendering and tests. */
  id: 'digits' | 'qwerty' | 'home' | 'bottom';
  /** Characters rendered on this row, left to right. */
  keys: readonly string[];
}

/**
 * Fixed character rows. Positions never change between exercises, input modes
 * or viewports, which is what lets muscle memory carry across sessions.
 */
export const KEY_ROWS: readonly KeyRow[] = [
  { id: 'digits', keys: [...'1234567890'] },
  { id: 'qwerty', keys: [...'QWERTYUIOP'] },
  { id: 'home', keys: [...'ASDFGHJKL'] },
  { id: 'bottom', keys: [...'ZXCVBNM'] }
];

/** Ordered punctuation keys in the utility row, before Space and Backspace. */
export const UTILITY_KEYS: readonly string[] = SUPPORTED_PUNCTUATION;

export function isSupportedCharacter(character: string): boolean {
  return Object.hasOwn(MORSE, character.toUpperCase());
}

/**
 * Resolve which keys should be enabled for an exercise.
 *
 * @param lessonCharacters cumulative curriculum characters when the exercise is
 *   lesson-scoped, or `undefined`/empty for unrestricted practice content.
 * @returns the enabled character set. Keys outside it stay visible in their
 *   fixed slot but render disabled, so the deck's geometry never changes.
 */
export function availableCharacters(
  lessonCharacters?: readonly string[] | null
): ReadonlySet<string> {
  const supported = new Set(SUPPORTED_CHARACTERS);
  if (!lessonCharacters || lessonCharacters.length === 0) return supported;
  const taught = new Set(lessonCharacters.map((character) => character.toUpperCase()));
  return new Set([...supported].filter((character) => taught.has(character)));
}
