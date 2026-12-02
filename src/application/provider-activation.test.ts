import { describe, expect, it } from 'vitest';
import { providersWithStoredKey } from './provider-activation';

const provider = (id: string, apiKey: string, isActive: boolean) => ({
  id, name: id, apiKey, baseUrl: `https://${id}.test/v1`, selectedModel: `${id}-model`, fetchedModels: [`${id}-model`], isActive,
});

describe('provider key activation', () => {
  it('activates a provider when its first usable key is entered', () => {
    const result = providersWithStoredKey({ active: provider('active', '', true), ready: provider('ready', '', false) }, 'ready', ' key-ready ');
    expect(result.ready).toMatchObject({ apiKey: 'key-ready', isActive: true });
    expect(result.active.isActive).toBe(false);
  });

  it('does not switch away from an active provider that already has a key', () => {
    const result = providersWithStoredKey({ active: provider('active', 'existing', true), ready: provider('ready', '', false) }, 'ready', 'key-ready');
    expect(result.active.isActive).toBe(true);
    expect(result.ready.isActive).toBe(false);
  });

  it('does not treat a key as the activation signal for a no-auth provider', () => {
    const result = providersWithStoredKey({ active: provider('active', '', true), local: { ...provider('local', '', false), auth: 'none' as const } }, 'local', 'ignored');
    expect(result.active.isActive).toBe(true);
    expect(result.local.isActive).toBe(false);
  });

  it('does not switch away from an active no-auth local provider when storing a key on another provider', () => {
    const result = providersWithStoredKey(
      { local: { ...provider('local', '', true), auth: 'none' as const }, remote: provider('remote', '', false) },
      'remote',
      'key-remote',
    );
    expect(result.local.isActive).toBe(true);
    expect(result.remote).toMatchObject({ apiKey: 'key-remote', isActive: false });
  });
});
