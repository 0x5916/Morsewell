import { MORSE } from '../training/sequence';

/** Every character the trainer can send and the keyboard can type. */
export const SUPPORTED_CHARACTERS: readonly string[] = Object.keys(MORSE);

export interface KeyRow {
  /** Stable row identifier used for rendering and tests. */
  id: 'digits' | 'qwerty' | 'home' | 'bottom' | 'utility';
  /** Characters rendered on this row, left to right. */
  keys: readonly string[];
  /** Leading inset in key units, used for the fixed QWERTY stagger. */
  offset: number;
}

/**
 * Fixed character rows. Positions never change between exercises, input modes
 * or viewports, which is what lets muscle memory carry across sessions.
 */
export const KEY_ROWS: readonly KeyRow[] = [
  { id: 'digits', keys: [...'1234567890'], offset: 0 },
  { id: 'qwerty', keys: [...'QWERTYUIOP'], offset: 0 },
  { id: 'home', keys: [...'ASDFGHJKL'], offset: 0.5 },
  { id: 'bottom', keys: [...'ZXCVBNM'], offset: 1 },
  { id: 'utility', keys: ['?', '/', ',', '.'], offset: 0 }
];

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
