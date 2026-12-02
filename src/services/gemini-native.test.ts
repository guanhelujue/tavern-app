import { afterEach, describe, expect, it, vi } from 'vitest';

import { completeGeminiNative, GEMINI_PERMISSIVE_SAFETY_SETTINGS } from './gemini-native';

afterEach(() => vi.unstubAllGlobals());

describe('Gemini native request', () => {
  it('sends all configured safety categories with OFF thresholds', async () => {
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '完成' }] } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await completeGeminiNative({
      baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
      model: 'gemini-2.5-flash', messages: [{ role: 'user', content: '你好' }],
      temperature: 0.5, maxTokens: 128, streaming: false,
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.safetySettings).toEqual(GEMINI_PERMISSIVE_SAFETY_SETTINGS);
  });

  it('flushes the final SSE event when the stream has no trailing newline', async () => {
    const fetchMock = vi.fn(async () => new Response(
      'data: {"candidates":[{"content":{"parts":[{"text":"完成"}]}}]}',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const result = await completeGeminiNative({
      baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
      model: 'gemini-2.5-flash', messages: [{ role: 'user', content: '你好' }],
      temperature: 0.5, maxTokens: 128, streaming: true,
    });

    expect(result.content).toBe('完成');
  });

  it('decodes UTF-8 text split across stream chunks and releases the reader', async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode('data: {"candidates":[{"content":{"parts":[{"text":"你好"}]}}]}\n');
    const splitAt = bytes.findIndex((value, index) => index > 0 && value >= 0x80);
    let released = false;
    let readCount = 0;
    const reader = {
      async read() {
        readCount += 1;
        if (readCount === 1) return { done: false, value: bytes.slice(0, splitAt + 1) };
        if (readCount === 2) return { done: false, value: bytes.slice(splitAt + 1) };
        return { done: true, value: undefined };
      },
      releaseLock() { released = true; },
    };
    const response = { ok: true, body: { getReader: () => reader } } as unknown as Response;
    vi.stubGlobal('fetch', vi.fn(async () => response));

    const result = await completeGeminiNative({
      baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
      model: 'gemini-2.5-flash', messages: [{ role: 'user', content: '你好' }],
      temperature: 0.5, maxTokens: 128, streaming: true,
    });

    expect(result.content).toBe('你好');
    expect(released).toBe(true);
  });

  it('does not put the API key in the URL when using header authentication', async () => {
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '完成' }] } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await completeGeminiNative({
      baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'secret-key',
      model: 'gemini-2.5-flash', messages: [{ role: 'user', content: '你好' }],
      temperature: 0.5, maxTokens: 128, streaming: false,
    });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).not.toContain('key=');
    expect((init as RequestInit).headers).toMatchObject({ 'x-goog-api-key': 'secret-key' });
  });

  it('releases the reader when a stream read fails', async () => {
    let released = false;
    const reader = {
      async read() { throw new Error('stream failed'); },
      releaseLock() { released = true; },
    };
    const response = { ok: true, body: { getReader: () => reader } } as unknown as Response;
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, _init?: RequestInit) => response));

    await expect(completeGeminiNative({
      baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
      model: 'gemini-2.5-flash', messages: [{ role: 'user', content: '你好' }],
      temperature: 0.5, maxTokens: 128, streaming: true,
    })).rejects.toThrow('stream failed');
    expect(released).toBe(true);
  });
});
