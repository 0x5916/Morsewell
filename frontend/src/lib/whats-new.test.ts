import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consumeTrainingVisit,
  hasLegacyLearningActivity,
  noteTrainingRoute,
  readWhatsNewVersion,
  rememberWhatsNewSeen,
  shouldAutoOpenWhatsNew,
  TRAINING_VISIT_STORAGE_KEY
} from './whats-new';
import { CW_STORAGE_KEYS, UI_STORAGE_KEYS } from './storageKeys';

type Input = Parameters<typeof shouldAutoOpenWhatsNew>[0];

let local: Map<string, string>;
let session: Map<string, string>;

function storage(map: Map<string, string>) {
  return {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key)
  };
}
const blocked = () => {
  throw new Error('blocked');
};

beforeEach(() => {
  local = new Map();
  session = new Map();
  vi.stubGlobal('localStorage', storage(local));
  vi.stubGlobal('sessionStorage', storage(session));
});
afterEach(() => vi.unstubAllGlobals());

const base: Input = {
  release: 'v0.2.0',
  versionState: { available: true, version: null },
  hasExistingActivity: false,
  hasActiveTraining: false,
  afterTraining: false
};
const version = (value: string | null, available = true) => ({ available, version: value });

describe('What’s New automatic announcements', () => {
  it.each(['v0.1.0-rc.1', 'v0.1.0', 'v0.1.1'])(
    'keeps the announcement dismissed on v0.1.2 after %s',
    (previous) => {
      expect(
        shouldAutoOpenWhatsNew({
          ...base,
          release: 'v0.1.2',
          versionState: version(previous),
          hasExistingActivity: true
        })
      ).toBe(false);
    }
  );

  it.each<[string, Partial<Input>, boolean]>([
    ['newcomer', {}, false],
    ['legacy activity', { hasExistingActivity: true }, true],
    ['previous release', { versionState: version('v0.1.0') }, true],
    ['same release', { hasExistingActivity: true, versionState: version('v0.2.0') }, false],
    [
      'stable release after RC1',
      { release: 'v0.1.0', versionState: version('v0.1.0-rc.1'), hasExistingActivity: true },
      false
    ],
    ['later release after RC1', { versionState: version('v0.1.0-rc.1') }, true],
    [
      'patch release after 0.1.0',
      { release: 'v0.1.1', versionState: version('v0.1.0'), hasExistingActivity: true },
      false
    ],
    [
      'patch release after RC1',
      { release: 'v0.1.1', versionState: version('v0.1.0-rc.1'), hasExistingActivity: true },
      false
    ],
    [
      'later release after 0.1.0',
      { release: 'v0.2.0', versionState: version('v0.1.0'), hasExistingActivity: true },
      true
    ],
    ['active training', { hasExistingActivity: true, hasActiveTraining: true }, false],
    ['after training', { hasExistingActivity: true, afterTraining: true }, false],
    [
      'unavailable storage',
      { hasExistingActivity: true, versionState: version(null, false) },
      false
    ]
  ])('resolves eligibility for %s', (_name, overrides, expected) => {
    expect(shouldAutoOpenWhatsNew({ ...base, ...overrides })).toBe(expected);
  });

  it('distinguishes a first sync from saved account activity', () => {
    const owner = 'account:learner:2';
    const lesson = `${CW_STORAGE_KEYS.lesson}.${owner}`;
    local.set(lesson, '1');
    expect(hasLegacyLearningActivity()).toBe(false);
    local.set(lesson, '2');
    expect(hasLegacyLearningActivity()).toBe(true);
    local.set(lesson, '1');
    local.set(`${CW_STORAGE_KEYS.pageSettingsUpdatedAt}.${owner}`, '2026-01-01T00:00:00Z');
    expect(hasLegacyLearningActivity()).toBe(true);
  });

  it('recognizes legacy lesson, settings and queued-progress indicators', () => {
    expect(hasLegacyLearningActivity()).toBe(false);
    local.set(`${CW_STORAGE_KEYS.lesson}.unclaimed`, '1');
    expect(hasLegacyLearningActivity()).toBe(true);
    local.clear();
    local.set(CW_STORAGE_KEYS.cwSettings, '{}');
    expect(hasLegacyLearningActivity()).toBe(true);
    local.clear();
    local.set(`${CW_STORAGE_KEYS.progressQueue}.unclaimed`, '[{"id":"progress"}]');
    expect(hasLegacyLearningActivity()).toBe(true);
  });

  it('persists the release and records training visits for one following Home visit', () => {
    expect(readWhatsNewVersion()).toEqual(version(null));
    rememberWhatsNewSeen('v0.2.0');
    expect(local.get(UI_STORAGE_KEYS.whatsNew)).toBe('v0.2.0');
    expect(readWhatsNewVersion()).toEqual(version('v0.2.0'));

    noteTrainingRoute('/settings');
    expect(session.has(TRAINING_VISIT_STORAGE_KEY)).toBe(false);
    noteTrainingRoute('/morse/practice');
    expect(consumeTrainingVisit()).toBe(true);
    expect(consumeTrainingVisit()).toBe(false);
    noteTrainingRoute('/morse/learn/session');
    expect(consumeTrainingVisit()).toBe(true);
  });

  it('fails closed when storage throws', () => {
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(readWhatsNewVersion()).toEqual(version(null, false));
    expect(() => rememberWhatsNewSeen('v0.2.0')).not.toThrow();
    expect(() => noteTrainingRoute('/morse/practice')).not.toThrow();
    expect(consumeTrainingVisit()).toBe(false);
  });
});
