import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings } from '../types/tavern';
import { requestCompletionWithUsage } from './llm';
import { deriveNovelRequestFailure, formatNovelRequestFailureContent } from './novel-request-lifecycle';

const settings: ApiSettings = {
  baseUrl: 'https://example.invalid/v1', apiKey: '', model: 'test-model', temperature: 0.5,
  maxTokens: 100, contextWindowMessages: 10, streamingEnabled: true, requestTimeoutMs: 15_000,
  requestRetryCount: 1, debugPromptInspectorEnabled: false, replyLengthPreset: 'normal', continuationOnTruncation: false,
};
const messages = [{ role: 'user' as const, content: 'test' }];
const encoder = new TextEncoder();

function successfulResponse(content: string) {
  return new Response(new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\n`));
    controller.close();
  } }), { status: 200 });
}

function interruptedResponse(content: string) {
  let reads = 0;
  return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
    reads += 1;
    if (reads === 1) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
    else controller.error(new Error('network interrupted'));
  } }), { status: 200 });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('通用正文传输生命周期', () => {
  it('explains provider capacity failures while retaining the diagnostic detail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: 'No capacity available for model test-model' } }), { status: 503 })));
    await expect(requestCompletionWithUsage({ apiSettings: { ...settings, requestRetryCount: 0 }, messages }))
      .rejects.toThrow('模型服务暂时繁忙，请稍后重试。上游信息：No capacity available for model test-model');
  });
  it('uses the configured compatible route on a Gemini host', async () => {
    const fetchMock = vi.fn().mockResolvedValue(successfulResponse('done'));
    vi.stubGlobal('fetch', fetchMock);
    const baseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
    const result = await requestCompletionWithUsage({ apiSettings: { ...settings, baseUrl, protocol: 'openai-compatible' }, messages });
    expect(result.content).toBe('done');
    expect(fetchMock.mock.calls[0][0]).toBe(baseUrl + '/chat/completions');
  });
  it.each(['response.incomplete', 'response.failed', 'missing', 'error', 'response.completed'])('honors the Responses terminal event: %s', async (type) => {
    const events: unknown[] = [{ type: 'response.output_text.delta', delta: 'draft' }];
    if (type !== 'missing') events.push({ type, message: '上游错误', response: {
      error: type === 'response.failed' ? { message: '上游错误' } : undefined,
      incomplete_details: type === 'response.incomplete' ? { reason: 'max_output_tokens' } : undefined,
      usage: { input_tokens: 15, output_tokens: 4 },
    } });
    const fetchMock = vi.fn().mockResolvedValue(new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')));
    vi.stubGlobal('fetch', fetchMock);
    const completion = requestCompletionWithUsage({ apiSettings: { ...settings, protocol: 'openai-responses' },
      messages, purpose: 'rewrite-write', onDelta: vi.fn() });
    if (type === 'response.incomplete' || type === 'response.completed') {
      await expect(completion).resolves.toMatchObject({ content: 'draft', finishReason: type === 'response.completed' ? 'stop' : 'max_output_tokens', promptTokens: 15, completionTokens: 4 });
    } else {
      await expect(completion).rejects.toMatchObject({ message: type === 'missing' ? expect.stringContaining('终态') : '上游错误', partialContent: 'draft' });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('长篇正文请求不设置客户端超时', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(successfulResponse('done')));
    const result = await requestCompletionWithUsage({ apiSettings: settings, messages, purpose: 'rewrite-write' });
    expect(result.content).toBe('done');
    expect(timer).not.toHaveBeenCalledWith(expect.any(Function), 15_000);
  });

  it('辅助请求继续使用配置的超时', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(successfulResponse('done')));
    await requestCompletionWithUsage({ apiSettings: settings, messages, purpose: 'utility-memory' });
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 15_000);
  });

  it('已经显示正文后网络中断不会重试或丢失正文', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(interruptedResponse('draft')).mockResolvedValueOnce(successfulResponse('refusal'));
    vi.stubGlobal('fetch', fetchMock);
    const deltas: string[] = [];
    let failure: unknown;
    try { await requestCompletionWithUsage({ apiSettings: settings, messages, purpose: 'rewrite-write', onDelta: (delta) => deltas.push(delta) }); }
    catch (error) { failure = error; }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deltas).toEqual(['draft']);
    expect(formatNovelRequestFailureContent('正在生成回复...', deriveNovelRequestFailure(failure))).toContain('draft');
  });

  it('用户停止生成时保留已经显示的正文', async () => {
    const external = new AbortController();
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"draft"}}]}\n\n'));
      init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
    } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    let failure: unknown;
    try { await requestCompletionWithUsage({ apiSettings: settings, messages, purpose: 'rewrite-write', signal: external.signal, onDelta: () => external.abort() }); }
    catch (error) { failure = error; }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deriveNovelRequestFailure(failure).aborted).toBe(true);
    expect(formatNovelRequestFailureContent('正在生成回复...', deriveNovelRequestFailure(failure))).toContain('draft');
  });

  it('首个请求在没有正文前失败时仍可重试', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('network interrupted')).mockResolvedValueOnce(successfulResponse('done'));
    vi.stubGlobal('fetch', fetchMock);
    const result = await requestCompletionWithUsage({ apiSettings: settings, messages, purpose: 'rewrite-write' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.content).toBe('done');
  });

  it('routes google-generate-content through Gemini native without failing adapter lookup', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'gemini-ok' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await requestCompletionWithUsage({
      apiSettings: {
        ...settings,
        providerId: 'gemini',
        protocol: 'google-generate-content',
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiKey: 'test-key',
        streamingEnabled: false,
      },
      messages,
    });
    expect(result.content).toBe('gemini-ok');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(':generateContent');
  });

  it('retries HTTP 429 rate-limit errors when retries are enabled', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'rate limit exceeded' } }), { status: 429 }))
      .mockResolvedValueOnce(successfulResponse('recovered'));
    vi.stubGlobal('fetch', fetchMock);
    const result = await requestCompletionWithUsage({
      apiSettings: { ...settings, requestRetryCount: 1 },
      messages,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.content).toBe('recovered');
  });
});
