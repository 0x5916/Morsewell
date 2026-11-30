import { describe, expect, it } from 'vitest';
import {
  isTestEnvironmentEnabled,
  officialSiteHost,
  parseOfficialSiteUrl,
  parseTestEnvironmentFlag,
  testEnvironmentNoticeState
} from './test-environment';

describe('test environment configuration', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['', false],
    [undefined, false],
    [null, false]
  ])('enables the notice only for an explicit true (%j)', (value, expected) => {
    expect(isTestEnvironmentEnabled(value)).toBe(expected);
    expect(parseTestEnvironmentFlag(value)).toBe(expected ? 'true' : 'false');
  });

  it('rejects ambiguous deployment values instead of guessing', () => {
    expect(() => parseTestEnvironmentFlag('yes')).toThrow(/PUBLIC_TEST_ENVIRONMENT/);
    expect(() => parseTestEnvironmentFlag('TRUE')).toThrow(/PUBLIC_TEST_ENVIRONMENT/);
    expect(() => parseTestEnvironmentFlag('1')).toThrow(/PUBLIC_TEST_ENVIRONMENT/);
  });

  it('defaults the official URL to the production site', () => {
    expect(parseOfficialSiteUrl(undefined)).toBe('https://morsewell.com');
    expect(parseOfficialSiteUrl('  ')).toBe('https://morsewell.com');
    expect(officialSiteHost(parseOfficialSiteUrl(undefined))).toBe('morsewell.com');
  });

  it('accepts a configured http(s) official URL', () => {
    expect(parseOfficialSiteUrl('https://example.test/morsewell')).toBe(
      'https://example.test/morsewell'
    );
    expect(officialSiteHost('https://www.example.test')).toBe('example.test');
  });

  it('rejects non-http official URLs and unusable host formatting', () => {
    expect(() => parseOfficialSiteUrl('ftp://example.test')).toThrow(/PUBLIC_OFFICIAL_URL/);
    expect(() => parseOfficialSiteUrl('not a url')).toThrow(/PUBLIC_OFFICIAL_URL/);
    expect(officialSiteHost('not a url')).toBe('morsewell.com');
  });

  it.each([
    [false, false, 'disabled'],
    [false, true, 'disabled'],
    [true, false, 'dialog'],
    [true, true, 'indicator']
  ] as const)('resolves enabled=%s dismissed=%s to %s', (enabled, dismissed, expected) => {
    expect(testEnvironmentNoticeState(enabled, dismissed)).toBe(expected);
  });
});
