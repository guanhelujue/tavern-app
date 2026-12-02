import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearProviderModelCache, discoverProviderModels } from './provider-model-discovery';

afterEach(() => {
  clearProviderModelCache();
  vi.useRealTimers();
});

describe('provider model discovery', () => {
  it('requests fresh models when the user explicitly refreshes a cached list', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'old-model' }] }) })
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'new-model' }] }) });
    const input = { providerId: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'test-key', fetchImpl };

    expect((await discoverProviderModels(input)).models).toEqual(['old-model']);
    const refreshed = await discoverProviderModels({ ...input, refresh: true });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(refreshed).toEqual({ models: ['new-model'], source: 'remote', cached: false });
  });

  it('uses a previous remote list if an explicit refresh fails', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'known-model' }] }) })
      .mockResolvedValueOnce({ ok: false, text: async () => 'unavailable' });
    const input = { providerId: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'test-key', fetchImpl };

    await discoverProviderModels(input);
    const refreshed = await discoverProviderModels({ ...input, refresh: true });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(refreshed).toEqual({ models: ['known-model'], source: 'remote', cached: true });
  });

  it('still reuses the cache for non-manual discovery', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true, text: async () => JSON.stringify({ data: [{ id: 'known-model' }] }),
    });
    const input = { providerId: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'test-key', fetchImpl };

    await discoverProviderModels(input);
    expect(await discoverProviderModels(input)).toEqual({
      models: ['known-model'], source: 'remote', cached: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns no static models without a key or when remote discovery has no cache', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const input = { providerId: 'glm', baseUrl: 'https://example.test/v1', fetchImpl };

    await expect(discoverProviderModels(input)).rejects.toThrow('鉴权');
    await expect(discoverProviderModels({ ...input, apiKey: 'test-key', refresh: true })).rejects.toThrow('offline');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('finishes a stalled request so the model picker can be retried', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn((_url: unknown, options?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }));
    const result = discoverProviderModels({
      providerId: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'test-key', fetchImpl,
    });
    const timedOut = expect(result).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await timedOut;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not reuse an authenticated list after switching credentials', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'account-a-model' }] }) })
      .mockResolvedValueOnce({ ok: false, status: 401, text: async () => 'unauthorized' });
    const input = { providerId: 'custom', baseUrl: 'https://example.test/v1', fetchImpl };
    await discoverProviderModels({ ...input, apiKey: 'account-a' });
    await expect(discoverProviderModels({ ...input, apiKey: 'account-b', refresh: true })).rejects.toThrow('HTTP 401');
    await expect(discoverProviderModels(input)).rejects.toThrow('鉴权');
  });

  it('discovers unauthenticated local text services without sending a key', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true, text: async () => JSON.stringify({ data: [{ id: 'local-model' }] }),
    });

    const result = await discoverProviderModels({
      providerId: 'custom', baseUrl: 'http://127.0.0.1:11434/v1', auth: 'none', fetchImpl,
    });

    expect(result).toEqual({ models: ['local-model'], source: 'remote', cached: false });
    expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:11434/v1/models', expect.objectContaining({
      headers: { Accept: 'application/json' },
    }));
  });

  it('keeps Gemini native and OpenAI-compatible proxy discovery on their selected protocols', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ models: [{ name: 'models/gemini-3-flash' }] }) })
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'gemini-proxy-model' }] }) });

    await discoverProviderModels({
      providerId: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'native-key',
      protocol: 'google-generate-content', auth: 'x-goog-api-key', fetchImpl,
    });
    await discoverProviderModels({
      providerId: 'gemini', baseUrl: 'https://proxy.example/v1', apiKey: 'proxy-key',
      protocol: 'openai-compatible', auth: 'bearer', fetchImpl,
    });

    expect(fetchImpl.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(fetchImpl.mock.calls[1][0]).toBe('https://proxy.example/v1/models');
    expect(fetchImpl.mock.calls[1][1]).toEqual(expect.objectContaining({
      headers: { Accept: 'application/json', Authorization: 'Bearer proxy-key' },
    }));
  });

  it('recognizes version-prefixed GLM endpoints and isolates protocol caches', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'glm-4' }] }) })
      .mockResolvedValueOnce({ ok: true, text: async () => JSON.stringify({ data: [{ id: 'proxy-glm' }] }) });
    const input = { providerId: 'glm', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'key', auth: 'bearer' as const, fetchImpl };

    await discoverProviderModels(input);
    await discoverProviderModels({ ...input, baseUrl: 'https://open.bigmodel.cn/api/paas/v4/', protocol: 'openai-compatible' });

    expect(fetchImpl.mock.calls[0][0]).toBe('https://open.bigmodel.cn/api/paas/v4/models');
    expect(fetchImpl.mock.calls[1][0]).toBe('https://open.bigmodel.cn/api/paas/v4/models');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
