import * as m from '#lib/paraglide/messages.js';
import type { KochTerrainHint } from './koch-terrain';

const CHAR_TOKEN = '\u0000';

export interface TerrainHintParts {
  before: string;
  character?: string;
  after: string;
}

function splitAroundToken(template: string): { before: string; after: string; found: boolean } {
  const idx = template.indexOf(CHAR_TOKEN);
  if (idx === -1) return { before: template, after: '', found: false };
  return {
    before: template.slice(0, idx),
    after: template.slice(idx + CHAR_TOKEN.length),
    found: true
  };
}

/** Splits a localized lesson heading around its character placeholder for monospace styling. */
export function lessonTitleParts(lessonStep: number): { before: string; after: string } {
  const template =
    lessonStep === 1
      ? m.home_lesson_title({ step: lessonStep, characters: CHAR_TOKEN })
      : m.learn_lesson_adds_title({ step: lessonStep, characters: CHAR_TOKEN });
  const { before, after } = splitAroundToken(template);
  return { before, after };
}

/**
 * Formats a structured Koch terrain hint into localized prose plus an optional
 * optically-sized monospace character token. Never displays visual Morse symbols.
 */
export function formatTerrainHint(hint: KochTerrainHint | undefined): TerrainHintParts | null {
  if (!hint) return null;

  switch (hint.kind) {
    case 'first-punctuation':
      return { before: m.learn_terrain_first_punctuation(), after: '' };
    case 'first-digit':
      return { before: m.learn_terrain_first_digit(), after: '' };
    case 'longer-rhythm':
      return { before: m.learn_terrain_longer_rhythm(), after: '' };
    case 'similar-rhythm': {
      const char = hint.similarChar;
      if (!char) {
        return { before: m.learn_terrain_longer_rhythm(), after: '' };
      }
      const { before, after, found } = splitAroundToken(
        m.learn_terrain_similar_rhythm({ character: CHAR_TOKEN })
      );
      return found ? { before, character: char, after } : { before, after: '' };
    }
  }
}
