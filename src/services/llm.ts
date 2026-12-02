import { recoverStructuredResponse } from '@/services/structured-response';
import {
  completeGeminiNative,
} from '@/services/gemini-native';
import type { ApiSettings, OpenAIChatMessage } from '@/types/tavern';
import { createNovelRequestAbortError } from '@/services/novel-request-lifecycle';
import { recordDebugSnapshot } from '@/services/debug-request-history';
import type { DebugRequestSnapshot } from '@/services/debug-request-history';
import { buildLlmHeaders, resolveWireProtocol, type WireProtocol } from '@/services/llm/auth';
import { withAbortableRetries } from '@/services/llm/retry';
import { getLlmAdapter } from '@/services/llm/adapters';
export {
  clearDebugRequestHistory,
  getDebugRequestHistory,
  subscribeDebugRequestHistory,
} from '@/services/debug-request-history';
export type { DebugRequestSnapshot } from '@/services/debug-request-history';

const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;


/** Purpose tags for the novel continuation pipeline — a distinct debug category. */
const CONTINUATION_PURPOSE_TAGS = new Set([
  'rewrite-write',
  'chapter-write',
  'fact-check',
  'extract-context',
  'outline',
  'style-extract',
]);

const MAIN_CHAT_PURPOSE_TAGS = new Set(['rewrite-write']);

export function isContinuationPurpose(purpose?: string): boolean {
  return purpose ? CONTINUATION_PURPOSE_TAGS.has(purpose) : false;
}

export function isMainChatPurpose(purpose?: string): boolean {
  return purpose ? MAIN_CHAT_PURPOSE_TAGS.has(purpose) : false;
}

function detectSystemPromptPresent(messages: OpenAIChatMessage[]) {
  return messages.some((message) => message.role === 'system' && message.content.trim().length > 0);
}

function sanitizeUrlForDebug(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return rawUrl.split('?')[0] ?? rawUrl;
  }
}

/** Metro/Expo terminal dump of the exact outgoing chat messages (injection diagnosis). */
export function logOutgoingLlmRequestToTerminal({
  model,
  baseUrl,
  streaming,
  thinkingDisabled,
  messages,
  purpose,
  fullDump,
}: {
  model: string;
  baseUrl: string;
  streaming: boolean;
  thinkingDisabled: boolean;
  messages: OpenAIChatMessage[];
  /** e.g. rewrite-write | utility-memory | utility-experience */
  purpose?: string;
  /** true = full messages dump; false = one-line digest only */
  fullDump: boolean;
}) {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return;
  const safeBaseUrl = sanitizeUrlForDebug(baseUrl);
  const systemPromptPresent = detectSystemPromptPresent(messages);
  const systemPromptLabel = systemPromptPresent ? 'YES' : 'NO';
  const purposeTag = purpose?.trim() || 'unknown';
  const isMainChat = isMainChatPurpose(purposeTag);
  const isContinuation = isContinuationPurpose(purposeTag);
  const banner = isMainChat
    ? `========== [llm-request ★${purposeTag.toUpperCase()}★] ==========`
    : isContinuation
      ? `========== [llm-request ★CONTINUATION ${purposeTag}★] ==========`
      : `========== [llm-request purpose=${purposeTag}] ==========`;
  const bannerEnd = isMainChat
    ? `========== [/llm-request ★${purposeTag.toUpperCase()}★] ==========`
    : isContinuation
      ? `========== [/llm-request ★CONTINUATION ${purposeTag}★] ==========`
      : `========== [/llm-request purpose=${purposeTag}] ==========`;

  if (!fullDump) {
    console.log(
      `[llm-request purpose=${purposeTag}${
        isMainChat ? ' ★MAIN★' : isContinuation ? ' ★CONTINUATION★' : ''
      }] model=${model} messageCount=${messages.length}`,
    );
    return;
  }

  console.log(banner);
  console.log(`model: ${model}`);
  console.log(`baseUrl: ${safeBaseUrl}`);
  console.log(`stream: ${streaming}${
    isMainChat
      ? ' （工作台正文）'
      : isContinuation
        ? ' （章节辅助请求）'
        : ' （辅助请求）'
  }`);
  console.log(`thinkingDisabled: ${thinkingDisabled}`);
  console.log(`purpose: ${purposeTag}${
    isMainChat
      ? ''
      : isContinuation
        ? ' ← 小说续写流水线'
        : ' ← 正文请求可按 rewrite-write 查找'
  }`);
  console.log(`messageCount: ${messages.length}`);
  console.log(
    `injectionHints: systemPrompt=${systemPromptLabel}`,
  );

  messages.forEach((message, index) => {
    const content = message.content ?? '';
    console.log(`--- [${index}] ${message.role} (${content.length} chars) ---`);
    console.log(content);
  });

  console.log(bannerEnd);
}

/** Terminal dump of the model response (when debug is enabled). */
function logOutgoingLlmRequestResponseToTerminal({
  content,
  finishReason,
  purpose,
  debugEnabled,
}: {
  content: string;
  finishReason?: string;
  purpose?: string;
  debugEnabled: boolean;
}) {
  if (!debugEnabled || typeof __DEV__ === 'undefined' || !__DEV__) return;

  const purposeTag = purpose?.trim() || 'unknown';
  const isMainChat = isMainChatPurpose(purposeTag);
  const isContinuation = isContinuationPurpose(purposeTag);
  const banner = isMainChat
    ? `========== [llm-response ★${purposeTag.toUpperCase()}★] ==========`
    : isContinuation
      ? `========== [llm-response ★CONTINUATION ${purposeTag}★] ==========`
      : `========== [llm-response purpose=${purposeTag}] ==========`;
  const bannerEnd = isMainChat
    ? `========== [/llm-response ★${purposeTag.toUpperCase()}★] ==========`
    : isContinuation
      ? `========== [/llm-response ★CONTINUATION ${purposeTag}★] ==========`
      : `========== [/llm-response purpose=${purposeTag}] ==========`;

  console.log(banner);
  console.log(`purpose: ${purposeTag}`);
  console.log(`finishReason: ${finishReason || '(none)'}`);
  console.log(`responseContent (${content.length} chars):`);
  console.log(content);
  console.log(bannerEnd);
}

function resolveTimeoutMs(apiSettings: ApiSettings) {
  const value = apiSettings.requestTimeoutMs;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 15_000) {
    return Math.min(value, 600_000);
  }
  return DEFAULT_REQUEST_TIMEOUT_MS;
}

function resolveRetryCount(apiSettings: ApiSettings) {
  const value = apiSettings.requestRetryCount;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(5, Math.max(0, Math.round(value)));
  }
  return 1;
}

class PartialStreamError extends Error {
  readonly partialContent: string;
  readonly aborted: boolean;

  constructor(error: Error, partialContent: string) {
    super(error.message);
    this.name = 'PartialStreamError';
    this.partialContent = partialContent;
    this.aborted = error.name === 'AbortError';
  }
}

class ModelRefusalError extends Error {
  constructor(reason: string) {
    super(reason ? `模型拒绝了这次请求。\n${reason}` : '模型拒绝了这次请求。');
  }
}

function isRetryableError(error: unknown) {
  // A retry would mix already-displayed text from one attempt with another,
  // then replace the whole bubble with only the last attempt's response.
  if (error instanceof PartialStreamError || error instanceof ModelRefusalError) return false;
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();

  if (message.includes('超时') || message.includes('timeout') || message.includes('network')) {
    return true;
  }

  if (
    message.includes('http 5') ||
    message.includes('502') ||
    message.includes('503') ||
    message.includes('504') ||
    message.includes('429') ||
    message.includes('暂时繁忙') ||
    message.includes('rate limit') ||
    message.includes('overloaded')
  ) {
    return true;
  }

  if (message.includes('fetch failed') || message.includes('failed to fetch')) {
    return true;
  }

  return false;
}

function formatEmptyResponseError(finishReason?: string) {
  const reason = finishReason?.trim();

  if (!reason || reason.toLowerCase() === 'stop') {
    return '服务未返回正文。';
  }

  if (isTruncationFinishReason(reason)) {
    return '模型返回为空或被截断。请在设置调高对应的长度上限（对话 / 记忆）后重试。';
  }

  const lower = reason.toLowerCase();
  if (lower.startsWith('content_filter') || lower.includes('prohibited_content')) {
    return (
      '模型因内容审核未返回正文。' +
      '部分厂商对成人或敏感剧情限制较严；可在设置把辅助小模型换成更宽松的厂商，或更换对话模型后重试。'
    );
  }

  return `模型没有返回内容（原因：${reason}）。`;
}

/** Provider stop reasons are not consistent, but these all mean the output hit a limit. */
export function isTruncationFinishReason(reason?: string): boolean {
  const normalized = reason?.trim().toLowerCase().replace(/[-\s]+/g, '_');
  return normalized === 'length'
    || normalized === 'max_tokens'
    || normalized === 'max_output_tokens'
    || normalized === 'max_completion_tokens'
    || normalized === 'token_limit'
    || normalized === 'incomplete_max_output_tokens';
}

type TokenUsage = {
  promptTokens?: number;
  completionTokens?: number;
};

type AssistantContentPart = { type?: string; text?: string; refusal?: string };

function refusalFromParts(parts: AssistantContentPart[]): string | undefined {
  const refusals = parts.filter((part) => part?.type === 'refusal');
  if (!refusals.length) return undefined;
  return refusals.map((part) => typeof part.refusal === 'string' ? part.refusal.trim() : '')
    .filter(Boolean).join('\n');
}

type ChatCompletionResponse = {
  choices?: {
    message?: {
      content?: string | AssistantContentPart[] | null;
      refusal?: string | null;
      reasoning_content?: string;
      reasoning?: string;
    };
    text?: string;
    finish_reason?: string;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: {
    message?: string;
  };
};

function extractAssistantText(payload: {
  message?: { content?: string | AssistantContentPart[] | null };
  text?: string;
  delta?: { content?: string | null; text?: string };
}): string {
  if (typeof payload.delta?.content === 'string' && payload.delta.content) {
    return payload.delta.content;
  }

  if (typeof payload.delta?.text === 'string' && payload.delta.text) {
    return payload.delta.text;
  }

  const content = payload.message?.content;

  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }

  if (typeof payload.text === 'string') {
    return payload.text;
  }

  return '';
}

function extractAssistantReasoning(payload: {
  message?: { reasoning_content?: string; reasoning?: string };
  delta?: { reasoning_content?: string | null; reasoning?: string | null };
}): string {
  const deltaReasoning = payload.delta?.reasoning_content ?? payload.delta?.reasoning;
  if (typeof deltaReasoning === 'string') return deltaReasoning;
  const messageReasoning = payload.message?.reasoning_content ?? payload.message?.reasoning;
  return typeof messageReasoning === 'string' ? messageReasoning : '';
}

export type ChatCompletionResult = {
  content: string;
  jsonRecovery?: { status: 'recovered' | 'repaired' | 'partial'; rawContent: string; diagnostics: string[] };
  /** Provider-returned reasoning/thinking trace. Never injected into later story context. */
  reasoningContent?: string;
  promptTokens?: number;
  completionTokens?: number;
  finishReason?: string;
  /** Actual model id used for this reply (may differ after fallback). */
  model?: string;
};

function extractUsage(usage?: {
  prompt_tokens?: number;
  completion_tokens?: number;
}): TokenUsage {
  if (!usage) {
    return {};
  }

  return {
    promptTokens:
      typeof usage.prompt_tokens === 'number' && Number.isFinite(usage.prompt_tokens)
        ? usage.prompt_tokens
        : undefined,
    completionTokens:
      typeof usage.completion_tokens === 'number' && Number.isFinite(usage.completion_tokens)
        ? usage.completion_tokens
        : undefined,
  };
}

async function executeChatCompletionRequest({
  apiSettings,
  messages,
  onDelta,
  onReasoningDelta,
  purpose,
  signal: externalSignal,
}: {
  apiSettings: ApiSettings;
  messages: OpenAIChatMessage[];
  onDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  purpose?: string;
  signal?: AbortSignal;
}): Promise<ChatCompletionResult & { finishReason?: string }> {
  let debugSnapshotRecorded = false;
  const recordSnapshot = (partial: Omit<DebugRequestSnapshot, 'at'> & { at?: string }) => {
    debugSnapshotRecorded = true;
    recordDebugSnapshot({
      ...partial,
      providerId: apiSettings.providerId,
      providerName: apiSettings.providerName,
    });
  };

  const baseUrl = apiSettings.baseUrl.trim().replace(/\/+$/, '');
  const effectiveModel = apiSettings.model.trim();
  const timeoutMs = resolveTimeoutMs(apiSettings);

  if (!baseUrl) {
    throw new Error('请先在设置中为当前激活厂商填写 Base URL。');
  }

  if (!effectiveModel) {
    throw new Error('请先选择可用模型（设置或对话页模型切换）。');
  }

  const debugEnabled = apiSettings.debugPromptInspectorEnabled;
  const thinkingDisabled = Boolean(apiSettings.thinkingDisabled);
  const protocol = resolveWireProtocol(apiSettings);
  const useGeminiNative = protocol === 'google-generate-content';

  logOutgoingLlmRequestToTerminal({
    model: effectiveModel,
    baseUrl,
    streaming: apiSettings.streamingEnabled,
    thinkingDisabled,
    messages,
    purpose,
    fullDump: debugEnabled,
  });

  const apiKey = apiSettings.apiKey.trim();

  const controller = new AbortController();
  let timedOut = false;
  // Long-form novel writing may pause between chunks, so it is governed by
  // the caller's signal. Auxiliary requests retain the configured timeout.
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  if (!isMainChatPurpose(purpose)) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  let partialContent = '';
  let emittedReasoning = false;
  const emitDelta = (delta: string) => {
    partialContent += delta;
    onDelta?.(delta);
  };
  const emitReasoningDelta = (delta: string) => {
    emittedReasoning = true;
    onReasoningDelta?.(delta);
  };
  const withPartialOutput = (error: Error) =>
    (onDelta && partialContent) || (onReasoningDelta && emittedReasoning)
      ? new PartialStreamError(error, partialContent)
      : error;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort);
    }
  }

  try {
    // OpenAI-compat for Gemini ignores safety_settings; use native generateContent instead.
    if (useGeminiNative) {
      try {
        const geminiResult = await completeGeminiNative({
          baseUrl,
          apiKey,
          model: effectiveModel,
          messages,
          temperature: apiSettings.temperature,
          maxTokens: apiSettings.maxTokens,
          streaming: apiSettings.streamingEnabled,
          includeThoughts: !thinkingDisabled,
          signal: controller.signal,
          onDelta: emitDelta,
          onReasoningDelta: emitReasoningDelta,
        });

        const content = geminiResult.content.trim();
        if (!content) {
          throw new Error(formatEmptyResponseError(geminiResult.finishReason));
        }

        if (debugEnabled) {
          recordSnapshot({
            model: effectiveModel,
            baseUrl,
            streaming: apiSettings.streamingEnabled,
            purpose,
            messages,
            responseContent: geminiResult.content,
            reasoningContent: geminiResult.reasoningContent,
            responseTokens: {
              promptTokens: geminiResult.promptTokens,
              completionTokens: geminiResult.completionTokens,
            },
            finishReason: geminiResult.finishReason,
          });
        }

        logOutgoingLlmRequestResponseToTerminal({
          content: geminiResult.content,
          finishReason: geminiResult.finishReason,
          purpose,
          debugEnabled,
        });

        return {
          content,
          reasoningContent: geminiResult.reasoningContent,
          promptTokens: geminiResult.promptTokens,
          completionTokens: geminiResult.completionTokens,
          finishReason: geminiResult.finishReason,
          model: effectiveModel,
        };
      } catch (geminiError) {
        if (debugEnabled) {
          recordSnapshot({
            model: effectiveModel,
            baseUrl,
            streaming: apiSettings.streamingEnabled,
            purpose,
            messages,
            error: geminiError instanceof Error ? geminiError.message : String(geminiError),
          });
        }
        throw geminiError;
      }
    }

    const adapter = getLlmAdapter(protocol);
    if (!adapter) throw new Error(`未找到 ${protocol} 的请求适配器。`);
    const body = adapter.buildBody({
      model: effectiveModel,
      messages,
      temperature: apiSettings.temperature,
      maxTokens: apiSettings.maxTokens,
      streaming: apiSettings.streamingEnabled,
      thinkingDisabled,
      modelCapability: apiSettings.modelCapability,
      thinkingConfigured: apiSettings.thinkingConfigured,
      apiSettings,
    });
    const headers = buildLlmHeaders(apiSettings, protocol);
    const endpoint = adapter.endpoint(baseUrl);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (apiSettings.streamingEnabled && response.ok) {
      const result = await readStreamingResponse(response, emitDelta, {
        continuationOnTruncation: apiSettings.continuationOnTruncation,
        protocol,
        onReasoningDelta: emitReasoningDelta,
      });

      if (apiSettings.debugPromptInspectorEnabled) {
        recordSnapshot({
          model: effectiveModel,
          baseUrl,
          streaming: true,
          purpose,
          messages,
          responseContent: result.content,
          reasoningContent: result.reasoningContent,
          responseTokens: {
            promptTokens: result.promptTokens,
            completionTokens: result.completionTokens,
          },
          finishReason: result.finishReason,
        });
      }

      logOutgoingLlmRequestResponseToTerminal({
        content: result.content,
        finishReason: result.finishReason,
        purpose,
        debugEnabled,
      });

      return { ...result, model: effectiveModel };
    }

    const responseText = await response.text();
    const responses = protocol === 'openai-responses' ? parseResponsesResponse(responseText) : undefined;
    const native = protocol === 'anthropic-messages' ? parseAnthropicResponse(responseText) : responses;
    const data = native ? undefined : parseChatCompletionResponse(responseText);
    const finishReason = native?.finishReason ?? data?.choices?.[0]?.finish_reason;

    if (!response.ok) {
      const error = new Error(
        normalizeProviderError(native?.error || data?.error?.message || responseText, response.status),
      );

      if (apiSettings.debugPromptInspectorEnabled) {
        recordSnapshot({
          model: effectiveModel,
          baseUrl,
          streaming: false,
          purpose,
          messages,
          finishReason,
          error: error.message,
        });
      }

      throw error;
    }

    const content = (native?.content ?? extractAssistantText(data?.choices?.[0] ?? {})).trim();
    const reasoningContent = (
      native?.reasoningContent ?? extractAssistantReasoning(data?.choices?.[0] ?? {})
    ).trim();

    if (!content) {
      const message = data?.choices?.[0]?.message;
      const messageRefusal = typeof message?.refusal === 'string' ? message.refusal.trim() : '';
      const partRefusal = Array.isArray(message?.content) ? refusalFromParts(message.content) : undefined;
      const refusal = responses?.refusal ?? (messageRefusal || partRefusal);
      const error = refusal !== undefined
        ? new ModelRefusalError(refusal)
        : new Error(formatEmptyResponseError(finishReason));

      if (apiSettings.debugPromptInspectorEnabled) {
        recordSnapshot({
          model: effectiveModel,
          baseUrl,
          streaming: false,
          purpose,
          messages,
          finishReason,
          error: error.message,
        });
      }

      throw error;
    }

    const usage = native?.usage ?? extractUsage(data?.usage);

    if (apiSettings.debugPromptInspectorEnabled) {
      recordSnapshot({
        model: effectiveModel,
        baseUrl,
        streaming: false,
        purpose,
        messages,
        responseContent: content,
        reasoningContent: reasoningContent || undefined,
        responseTokens: {
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
        },
        finishReason,
      });
    }

    logOutgoingLlmRequestResponseToTerminal({
      content: content,
      finishReason,
      purpose,
      debugEnabled,
    });

    const truncated =
      isTruncationFinishReason(finishReason) && !apiSettings.continuationOnTruncation
        ? '\n\n（回复因长度上限被截断；可在设置调高对话长度上限，或开启「截断时自动续写」）'
        : '';

    return {
      content: `${content}${truncated}`,
      reasoningContent: reasoningContent || undefined,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      finishReason,
      model: effectiveModel,
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      if (externalSignal?.aborted) {
        throw withPartialOutput(createNovelRequestAbortError());
      }

      if (!timedOut) {
        throw withPartialOutput(error);
      }

      const timeoutError = new Error(
        `请求超时（>${Math.round(timeoutMs / 1000)}s）。请检查网络或在高级设置中调高超时时间。`,
      );

      if (apiSettings.debugPromptInspectorEnabled) {
        recordSnapshot({
          model: effectiveModel,
          baseUrl,
          streaming: apiSettings.streamingEnabled,
          purpose,
          messages,
          error: timeoutError.message,
        });
      }

      throw withPartialOutput(timeoutError);
    }

    if (apiSettings.debugPromptInspectorEnabled && !debugSnapshotRecorded && error instanceof Error) {
      recordSnapshot({
        model: effectiveModel,
        baseUrl,
        streaming: apiSettings.streamingEnabled,
        purpose,
        messages,
        error: error.message,
      });
    }

    throw error instanceof Error ? withPartialOutput(error) : error;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

const TRUNCATION_NOTICE_SUFFIX =
  '\n\n（回复因长度上限被截断；可在设置调高对话长度上限，或开启「截断时自动续写」）';

function stripTruncationNotice(content: string) {
  return content.endsWith(TRUNCATION_NOTICE_SUFFIX)
    ? content.slice(0, -TRUNCATION_NOTICE_SUFFIX.length).trim()
    : content.trim();
}

/**
 * Lightweight completion for memory / utility JSON jobs.
 * Honors apiSettings.streamingEnabled (memory path prefers true for provider reliability).
 * Returns the full collected content string; non-empty truncated replies are kept.
 */
/**
 * Non-streaming completion that surfaces raw usage + delta callback.
 * Used by the continuation pipeline so per-task token stats can be recorded.
 */
export async function requestCompletionWithUsage({
  apiSettings,
  messages,
  purpose = 'utility',
  onDelta,
  onReasoningDelta,
  maxTokens,
  temperature,
  stripNotice = true,
  signal,
  responseFormat,
  validateJson,
  allowPartialJson,
}: {
  apiSettings: ApiSettings;
  messages: OpenAIChatMessage[];
  /** Terminal tag: chapter-write | rule-audit | fact-check | extract-context | … */
  purpose?: string;
  onDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  maxTokens?: number;
  temperature?: number;
  /** Strip the truncation notice suffix before returning. Defaults true. */
  stripNotice?: boolean;
  /** Abort an in-flight utility request together with the main novel turn. */
  signal?: AbortSignal;
  /** Only model-authored JSON; transport responses and prose stay untouched. */
  responseFormat?: 'json';
  validateJson?: (value: unknown) => boolean;
  allowPartialJson?: boolean;
}): Promise<ChatCompletionResult> {
  const completionSettings: ApiSettings = {
    ...apiSettings,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
  };

  const result = await withAbortableRetries({
    retryCount: resolveRetryCount(completionSettings),
    signal,
    shouldRetry: isRetryableError,
    run: () =>
      executeChatCompletionRequest({
        apiSettings: completionSettings,
        messages,
        onDelta,
        onReasoningDelta,
        purpose,
        signal,
      }),
  });

  const completion = {
    ...result,
    content: stripNotice ? stripTruncationNotice(result.content) : result.content.trim(),
  };
  if (responseFormat !== 'json') return completion;
  return recoverStructuredResponse(completion, {
    signal,
    allowPartial: allowPartialJson,
    validate: validateJson ?? ((value) => value !== null && typeof value === 'object'),
    repair: (prompt) => executeChatCompletionRequest({
      apiSettings: { ...completionSettings, streamingEnabled: false, continuationOnTruncation: false,
        temperature: Math.min(completionSettings.temperature, 0.3) },
      messages: [...messages, { role: 'assistant', content: completion.content }, { role: 'user', content: prompt }],
      purpose: `${purpose}-json-repair`,
      signal,
    }),
  });
}

export async function requestPlainCompletion({
  apiSettings,
  messages,
  purpose = 'utility',
  signal,
  responseFormat,
  validateJson,
}: {
  apiSettings: ApiSettings;
  messages: OpenAIChatMessage[];
  /** Terminal tag: utility-memory | utility-experience | … */
  purpose?: string;
  signal?: AbortSignal;
  responseFormat?: 'json';
  validateJson?: (value: unknown) => boolean;
}): Promise<string> {
  if (responseFormat === 'json') {
    const result = await requestCompletionWithUsage({ apiSettings, messages, purpose, signal, responseFormat, validateJson });
    return result.content;
  }
  const plainSettings: ApiSettings = {
    ...apiSettings,
    temperature: Math.min(apiSettings.temperature, 0.6),
  };

  const result = await withAbortableRetries({
    retryCount: resolveRetryCount(plainSettings),
    signal,
    shouldRetry: isRetryableError,
    run: () =>
      executeChatCompletionRequest({
        apiSettings: plainSettings,
        messages,
        purpose,
        signal,
      }),
  });

  const content = stripTruncationNotice(result.content);

  // Non-empty truncated replies are usable (e.g. memory clamp); only empty+length throws upstream.
  if (
    !plainSettings.continuationOnTruncation ||
    !isTruncationFinishReason(result.finishReason) ||
    !content
  ) {
    return content;
  }

  const continued = await executeChatCompletionRequest({
    apiSettings: { ...plainSettings, continuationOnTruncation: false },
    messages: [
      ...messages,
      { role: 'assistant', content },
      {
        role: 'user',
        content: '请从上一轮被截断处无缝继续，不要重复已写出的内容，不要道歉或解释。',
      },
    ],
    purpose,
    signal,
  });

  return `${content}\n${stripTruncationNotice(continued.content)}`;
}

export async function readStreamingResponse(
  response: Response,
  onDelta?: (delta: string) => void,
  options?: {
    continuationOnTruncation?: boolean;
    protocol?: WireProtocol;
    onReasoningDelta?: (delta: string) => void;
  },
): Promise<ChatCompletionResult> {
  if (!response.ok) {
    const responseText = await response.text();
    const nativeError = options?.protocol === 'anthropic-messages'
      ? parseAnthropicResponse(responseText).error
      : options?.protocol === 'openai-responses'
        ? parseResponsesResponse(responseText).error
        : undefined;
    const data = parseChatCompletionResponse(responseText);

    throw new Error(normalizeProviderError(nativeError || data.error?.message || responseText, response.status));
  }

  if (!response.body) {
    throw new Error('当前运行环境不支持流式响应。');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullContent = '';
  let fullReasoningContent = '';
  let usage: TokenUsage = {};
  let finishReason = '';

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const parsed = parseStreamingLine(line, options?.protocol);

        if (parsed.finishReason) {
          finishReason = parsed.finishReason;
        }

        if (parsed.usage.promptTokens !== undefined || parsed.usage.completionTokens !== undefined) {
          usage = {
            promptTokens: parsed.usage.promptTokens ?? usage.promptTokens,
            completionTokens: parsed.usage.completionTokens ?? usage.completionTokens,
          };
        }

        if (parsed.delta) {
          fullContent += parsed.delta;
          onDelta?.(parsed.delta);
        }
        if (parsed.reasoningDelta) {
          fullReasoningContent += parsed.reasoningDelta;
          options?.onReasoningDelta?.(parsed.reasoningDelta);
        }
      }
    }

    buffer += decoder.decode();

    if (buffer) {
      const parsed = parseStreamingLine(buffer, options?.protocol);

      if (parsed.finishReason) {
        finishReason = parsed.finishReason;
      }

      if (parsed.usage.promptTokens !== undefined || parsed.usage.completionTokens !== undefined) {
        usage = {
          promptTokens: parsed.usage.promptTokens ?? usage.promptTokens,
          completionTokens: parsed.usage.completionTokens ?? usage.completionTokens,
        };
      }

      if (parsed.delta) {
        fullContent += parsed.delta;
        onDelta?.(parsed.delta);
      }
      if (parsed.reasoningDelta) {
        fullReasoningContent += parsed.reasoningDelta;
        options?.onReasoningDelta?.(parsed.reasoningDelta);
      }
    }
  } catch (error) {
    // Partial content has already been delivered through onDelta. Never turn a
    // failed stream into a successful completion; callers must persist it as a
    // cancelled/error request and offer recovery.
    throw error;
  } finally {
    reader.releaseLock();
  }

  if (options?.protocol === 'openai-responses' && !finishReason) {
    throw new Error('Responses 数据流在收到终态之前结束。');
  }
  if (!fullContent.trim()) {
    throw new Error(formatEmptyResponseError(finishReason || undefined));
  }

  const truncated =
    isTruncationFinishReason(finishReason) && !options?.continuationOnTruncation
      ? TRUNCATION_NOTICE_SUFFIX
      : '';

  return {
    content: `${fullContent.trim()}${truncated}`,
    reasoningContent: fullReasoningContent.trim() || undefined,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    finishReason: finishReason || undefined,
  };
}

function parseStreamingLine(line: string, protocol: WireProtocol = 'openai-compatible'): {
  delta: string;
  reasoningDelta: string;
  usage: TokenUsage;
  finishReason?: string;
} {
  const trimmedLine = line.trim();

  if (!trimmedLine || !trimmedLine.startsWith('data:')) {
    return { delta: '', reasoningDelta: '', usage: {} };
  }

  const payload = trimmedLine.replace(/^data:\s*/, '');

  if (payload === '[DONE]') {
    return { delta: '', reasoningDelta: '', usage: {} };
  }

  let chunk: Record<string, unknown>;

  try {
    chunk = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return { delta: '', reasoningDelta: '', usage: {} };
  }

  const error = chunk.error as { message?: string } | undefined;
  if (error?.message) {
    throw new Error(error.message);
  }

  if (protocol === 'anthropic-messages') {
    const delta = chunk.delta as { type?: string; text?: string; thinking?: string } | undefined;
    const usage = chunk.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    const message = chunk.message as { usage?: { input_tokens?: number } } | undefined;
    return {
      delta: delta?.type === 'text_delta' ? delta.text ?? '' : '',
      reasoningDelta: delta?.type === 'thinking_delta' ? delta.thinking ?? delta.text ?? '' : '',
      usage: {
        promptTokens: usage?.input_tokens ?? message?.usage?.input_tokens,
        completionTokens: usage?.output_tokens,
      },
      finishReason:
        (chunk as { type?: string }).type === 'message_delta'
          ? ((delta as { stop_reason?: string } | undefined)?.stop_reason ?? undefined)
          : undefined,
    };
  }

  if (protocol === 'openai-responses') {
    const type = typeof chunk.type === 'string' ? chunk.type : '';
    if (type === 'error') {
      throw new Error(typeof chunk.message === 'string' ? chunk.message : 'Responses 服务报告错误。');
    }
    if (type === 'response.output_text.delta') {
      return { delta: typeof chunk.delta === 'string' ? chunk.delta : '', reasoningDelta: '', usage: {} };
    }
    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning.delta') {
      return { delta: '', reasoningDelta: typeof chunk.delta === 'string' ? chunk.delta : '', usage: {} };
    }
    if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
      const response = chunk.response as {
        error?: { message?: string };
        incomplete_details?: { reason?: string };
        usage?: { input_tokens?: number; output_tokens?: number };
      } | undefined;
      if (type === 'response.failed') throw new Error(response?.error?.message || 'Responses 生成失败。');
      const reason = response?.incomplete_details?.reason;
      if (type === 'response.incomplete' && !isTruncationFinishReason(reason)) {
        throw new Error(`Responses 未完成生成：${reason || '原因未知'}。`);
      }
      return {
        delta: '',
        reasoningDelta: '',
        usage: {
          promptTokens: response?.usage?.input_tokens,
          completionTokens: response?.usage?.output_tokens,
        },
        finishReason: type === 'response.completed' ? 'stop' : reason,
      };
    }
  }

  const choices = chunk.choices as {
    delta?: {
      content?: string | null;
      text?: string;
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
    finish_reason?: string | null;
  }[] | undefined;
  const choice = choices?.[0];
  const usage = chunk.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;

  return {
    delta: extractAssistantText({ delta: choice?.delta }),
    reasoningDelta: extractAssistantReasoning({ delta: choice?.delta }),
    usage: extractUsage(usage),
    finishReason: choice?.finish_reason ?? undefined,
  };
}

function parseAnthropicResponse(responseText: string): {
  content: string;
  reasoningContent?: string;
  usage: TokenUsage;
  finishReason?: string;
  error?: string;
} {
  if (!responseText) return { content: '', usage: {} };
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    return { content: '', usage: {}, error: responseText };
  }
  const error = data.error as { message?: string } | undefined;
  const content = Array.isArray(data.content)
    ? data.content
        .map((item) => {
          const row = item as { type?: string; text?: string };
          return row.type === 'text' ? row.text ?? '' : '';
        })
        .join('')
    : '';
  const reasoningContent = Array.isArray(data.content)
    ? data.content
        .map((item) => {
          const row = item as { type?: string; thinking?: string; text?: string };
          return row.type === 'thinking' ? row.thinking ?? row.text ?? '' : '';
        })
        .join('')
        .trim()
    : '';
  const usage = data.usage as { input_tokens?: number; output_tokens?: number } | undefined;
  const stopReason = typeof data.stop_reason === 'string' ? data.stop_reason : undefined;
  return {
    content,
    reasoningContent: reasoningContent || undefined,
    usage: {
      promptTokens: usage?.input_tokens,
      completionTokens: usage?.output_tokens,
    },
    finishReason: stopReason === 'max_tokens' ? 'length' : stopReason,
    error: error?.message,
  };
}

function parseResponsesResponse(responseText: string): {
  content: string;
  refusal?: string;
  reasoningContent?: string;
  usage: TokenUsage;
  finishReason?: string;
  error?: string;
} {
  if (!responseText) return { content: '', usage: {} };
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    return { content: '', usage: {}, error: responseText };
  }
  const error = data.error as { message?: string } | undefined;
  const outputText = typeof data.output_text === 'string' ? data.output_text : '';
  const output = Array.isArray(data.output) ? data.output : [];
  const parts = output.flatMap((item) => {
    const row = item as { content?: AssistantContentPart[] };
    return Array.isArray(row?.content) ? row.content : [];
  });
  const content = outputText || parts
    .filter((part) => part.type === 'output_text' || part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');
  const reasoningContent = output
    .flatMap((item) => {
      const row = item as {
        type?: string;
        summary?: { type?: string; text?: string }[];
        content?: { type?: string; text?: string }[];
      };
      if (row.type !== 'reasoning') return [];
      return [...(row.summary ?? []), ...(row.content ?? [])];
    })
    .map((part) => part.text ?? '')
    .join('')
    .trim();
  const usage = data.usage as { input_tokens?: number; output_tokens?: number } | undefined;
  const incompleteDetails = data.incomplete_details as { reason?: string } | undefined;
  const status = typeof data.status === 'string' ? data.status : undefined;
  return {
    content,
    refusal: refusalFromParts(parts),
    reasoningContent: reasoningContent || undefined,
    usage: {
      promptTokens: usage?.input_tokens,
      completionTokens: usage?.output_tokens,
    },
    finishReason: incompleteDetails?.reason ?? (status === 'completed' ? 'stop' : status),
    error: error?.message,
  };
}

function normalizeProviderError(rawMessage: string | undefined, status: number) {
  const message = rawMessage?.trim() || `请求失败：HTTP ${status}`;
  if (status === 429 || /no capacity|capacity unavailable|overloaded|rate.?limit/i.test(message)) {
    return `模型服务暂时繁忙，请稍后重试。上游信息：${message}`;
  }
  if (
    status === 401 ||
    /authentication fails?|unauthori[sz]ed|invalid api key|api key/i.test(message)
  ) {
    return '模型认证失败：请到设置检查 API Key、Base URL 与模型配置。';
  }
  return message;
}

function parseChatCompletionResponse(responseText: string): ChatCompletionResponse {
  if (!responseText) {
    return {};
  }

  try {
    return JSON.parse(responseText) as ChatCompletionResponse;
  } catch {
    return { error: { message: responseText } };
  }
}
