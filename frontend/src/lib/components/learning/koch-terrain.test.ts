import { describe, expect, it } from 'vitest';
import { LESSONS } from '../../training/sequence';
import { KOCH_TERRAIN, getKochLessonTerrain } from './koch-terrain';

function byChar(char: string) {
  const entry = KOCH_TERRAIN.find((item) => item.chars === char);
  if (!entry) throw new Error(`Missing Koch terrain entry for ${char}`);
  return entry;
}

describe('koch-terrain deterministic difficulty model', () => {
  it('scores all 39 Koch lessons deterministically with bounded fields', () => {
    expect(KOCH_TERRAIN).toHaveLength(LESSONS.length);

    for (let i = 0; i < LESSONS.length; i++) {
      const entry = KOCH_TERRAIN[i];
      expect(entry.step).toBe(i + 1);
      expect(entry.chars).toBe(LESSONS[i]);
      expect(getKochLessonTerrain(i + 1)).toEqual(entry);
      expect(entry.elevation).toBeGreaterThanOrEqual(0);
      expect(entry.elevation).toBeLessThanOrEqual(1);
      expect(entry.climbScore).toBeGreaterThanOrEqual(0);
      expect(entry.climbScore).toBeLessThanOrEqual(1);
      expect(entry.ditDahBalance).toBeGreaterThanOrEqual(-1);
      expect(entry.ditDahBalance).toBeLessThanOrEqual(1);
      expect(['breather', 'standard', 'ridge']).toContain(entry.tier);
    }
  });

  it('classifies short 1–2 element breathers strictly below punctuation and digit ridges', () => {
    const breathers = ['E', 'T', 'A', 'N', 'I'].map(byChar);
    const ridges = ['.', '0', ',', '/', '?', '5', '6'].map(byChar);

    const maxBreather = Math.max(...breathers.map((b) => b.climbScore));
    const minRidge = Math.min(...ridges.map((r) => r.climbScore));

    for (const b of breathers) {
      expect(b.tier, `${b.chars} should be a breather`).toBe('breather');
    }
    for (const r of ridges) {
      expect(r.tier, `${r.chars} should be a ridge`).toBe('ridge');
    }
    expect(maxBreather).toBeLessThan(minRidge);
    expect(maxBreather).toBeLessThan(0.25);
    expect(minRidge).toBeGreaterThanOrEqual(0.68);
  });

  it('creates genuine valley elevation dips on N and E after the first punctuation ridge', () => {
    const dot = byChar('.');
    const n = byChar('N');
    const e = byChar('E');
    const zero = byChar('0');

    expect(dot.terrainHint).toEqual({ kind: 'first-punctuation' });
    expect(zero.terrainHint).toEqual({ kind: 'first-digit' });
    expect(byChar('J').tier).toBe('standard');
    expect(byChar('F').tier).toBe('standard');
    expect(n.elevation).toBeLessThan(dot.elevation - 0.15);
    expect(e.elevation).toBeLessThan(dot.elevation - 0.15);
    expect(zero.elevation).toBeGreaterThan(e.elevation + 0.25);
  });

  it('registers elevated climb scores and confusable neighbors on known acoustic collisions', () => {
    const r = byChar('R');
    const u = byChar('U');
    const h = byChar('H');
    const six = byChar('6');

    // U collides acoustically with already-unlocked S.
    expect(u.climbScore).toBeGreaterThan(r.climbScore + 0.15);
    expect(u.closestConfusableChar).toBe('S');

    // H collides tightly with S and 5, registering as a ridge with a similar-rhythm hint.
    expect(h.tier).toBe('ridge');
    expect(h.climbScore).toBeGreaterThanOrEqual(0.68);
    expect(['5', 'S']).toContain(h.closestConfusableChar);
    expect(h.terrainHint?.kind).toBe('similar-rhythm');
    expect(['5', 'S']).toContain(h.terrainHint?.similarChar);

    // 6 collides tightly with B/H/5.
    expect(six.tier).toBe('ridge');
    expect(six.climbScore).toBeGreaterThan(0.8);
    expect(['B', 'H', '5']).toContain(six.closestConfusableChar);
  });

  it('computes dit/dah balance cleanly for pure dit, pure dah, and balanced characters', () => {
    expect(byChar('S').ditDahBalance).toBe(-1);
    expect(byChar('E').ditDahBalance).toBe(-1);
    expect(byChar('T').ditDahBalance).toBe(1);
    expect(byChar('O').ditDahBalance).toBe(1);
    expect(byChar('0').ditDahBalance).toBe(1);
    expect(byChar('A').ditDahBalance).toBe(0);
    expect(byChar('.').ditDahBalance).toBe(0);
  });
});
