import { describe, expect, it } from 'vitest';
import {
  availableCharacters,
  isSupportedCharacter,
  KEY_ROWS,
  SUPPORTED_CHARACTERS,
  SUPPORTED_PUNCTUATION,
  UTILITY_KEYS
} from './keyboard-layout';
import { MORSE } from '../training/sequence';

describe('single-layer keyboard layout', () => {
  it('renders every supported character exactly once', () => {
    const rendered = [...KEY_ROWS.flatMap((row) => row.keys), ...UTILITY_KEYS];
    expect(rendered.slice().sort()).toEqual([...SUPPORTED_CHARACTERS].sort());
    expect(new Set(rendered).size).toBe(rendered.length);
  });

  it('stays a single layer: all supported characters are directly accessible', () => {
    const rendered = new Set([...KEY_ROWS.flatMap((row) => row.keys), ...UTILITY_KEYS]);
    for (const character of Object.keys(MORSE)) expect(rendered.has(character)).toBe(true);
  });

  it('keeps the QWERTY letter rows and digit strip in their standard order', () => {
    expect(KEY_ROWS.map((row) => row.id)).toEqual(['digits', 'qwerty', 'home', 'bottom']);
    expect(KEY_ROWS[0].keys.join('')).toBe('1234567890');
    expect(KEY_ROWS[1].keys.join('')).toBe('QWERTYUIOP');
    expect(KEY_ROWS[2].keys.join('')).toBe('ASDFGHJKL');
    expect(KEY_ROWS[3].keys.join('')).toBe('ZXCVBNM');
  });

  it('lists the supported punctuation in a fixed utility order', () => {
    expect([...SUPPORTED_PUNCTUATION]).toEqual(['.', ',', '/', '?']);
    expect([...UTILITY_KEYS]).toEqual(['.', ',', '/', '?']);
  });

  it('accepts every supported character and rejects unsupported ones', () => {
    for (const character of Object.keys(MORSE)) expect(isSupportedCharacter(character)).toBe(true);
    expect(isSupportedCharacter('é')).toBe(false);
    expect(isSupportedCharacter(' ')).toBe(false);
  });
});

describe('curriculum-derived availability', () => {
  it('enables the whole supported set for unrestricted practice', () => {
    expect(availableCharacters()).toEqual(new Set(Object.keys(MORSE)));
    expect(availableCharacters(null)).toEqual(new Set(Object.keys(MORSE)));
    expect(availableCharacters([])).toEqual(new Set(Object.keys(MORSE)));
  });

  it('enables only the cumulative characters a lesson has taught', () => {
    expect(availableCharacters(['K', 'M'])).toEqual(new Set(['K', 'M']));
    expect(availableCharacters(['K', 'M'].map((character) => character.toLowerCase()))).toEqual(
      new Set(['K', 'M'])
    );
  });

  it('grows the enabled set as punctuation and digits enter the curriculum', () => {
    const throughPunctuation = ['K', 'M', 'R', 'S', 'U', 'A', 'P', 'T', 'L', 'O', 'W', 'I', '.'];
    expect(availableCharacters(throughPunctuation)).toContain('.');
    expect(availableCharacters(throughPunctuation)).not.toContain(',');
    expect(availableCharacters([...throughPunctuation, '0'])).toContain('0');
  });

  it('ignores characters the trainer cannot send', () => {
    expect(availableCharacters(['K', 'é', ' '])).toEqual(new Set(['K']));
  });
});
