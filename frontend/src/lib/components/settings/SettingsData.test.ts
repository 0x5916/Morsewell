import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { learningSyncState } from '../../learning-sync.svelte';
import SettingsData from './SettingsData.svelte';

const props = { pending: 0, error: null, syncing: false, synced: true };

describe('settings synchronization clarity', () => {
  it('keeps device-only language for a guest', () => {
    const { body } = render(SettingsData, {
      props: { ...props, owner: 'unclaimed' }
    });
    expect(body).toContain('Clear guest progress');
    expect(body).not.toContain('Clear account history cache');
    expect(body).toContain('Review results stay on this device');
    expect(body).not.toContain('newer learning evidence can synchronize');
  });

  const account = { ...props, owner: 'account:one', onSync() {} };
  const learning = { ...learningSyncState, ...account, initialized: true };
  it('shows one manual sync and confirms only when both ledgers agree', () => {
    const { body } = render(SettingsData, { props: { ...account, learning } });
    expect(body.match(/Sync now/g)).toHaveLength(1);
    expect(body).toContain('History synced to your account.');
    expect(body).not.toContain('Clear guest progress');
  });
  it.each([
    { pending: 2 },
    { rejected: 1 },
    { blocked: 1 },
    { error: 'UPLOAD_FAILED' },
    { unavailable: true },
    { syncing: true },
    { synced: false },
    { owner: 'account:two' }
  ])('does not promise success for evidence state %j', (change) => {
    const { body } = render(SettingsData, {
      props: { ...account, learning: { ...learning, ...change } }
    });
    expect(body).not.toContain('History synced to your account.');
    expect(body).not.toContain('Discard rejected training history');
  });

  it('distinguishes legacy local review results from syncable account evidence', () => {
    const { body } = render(SettingsData, {
      props: { ...props, owner: 'account:one' }
    });
    expect(body).toContain('Older review results from this device stay local');
    expect(body).toContain('newer learning evidence can synchronize with your account');
    expect(body).not.toContain('Review results stay on this device');
  });
});
