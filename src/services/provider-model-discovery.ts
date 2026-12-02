import { buildModelsEndpoint, filterTextModels } from '../utils/models';
import type { LlmProvider } from '../types/tavern';
import { isGeminiGenerativeLanguageBaseUrl, resolveGeminiNativeRoot } from './gemini-native';

const MODEL_CACHE_TTL_MS = 10 * 60_000;
const MODEL_REQUEST_TIMEOUT_MS = 15_000;

export type DiscoveredModels = {
  models: string[];
  source: 'remote';
  cached: boolean;
};

type CacheEntry = {
  models: string[];
  source: 'remote';
  cachedAt: number;
  apiKey: string;
  auth?: LlmProvider['auth'];
};
const cache = new Map<string, CacheEntry>();

function providerModelsEndpoint(providerId: string | undefined, baseUrl: string, protocol?: LlmProvider['protocol']) {
  const root = baseUrl.trim().replace(/\/+$/, '');
  if (!root) return '';
  if (protocol === 'google-generate-content' || (!protocol && (providerId === 'gemini' || isGeminiGenerativeLanguageBaseUrl(root)))) {
    return `${resolveGeminiNativeRoot(root)}/models`;
  }
  return buildModelsEndpoint(root);
}

function authHeaders(
  providerId: string | undefined,
  apiKey: string,
  auth?: LlmProvider['auth'],
): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const key = apiKey.trim();
  if (!key) return headers;
  if (auth === 'none') return headers;
  if (auth === 'x-goog-api-key' || (!auth && providerId === 'gemini')) headers['x-goog-api-key'] = key;
  else if (auth === 'x-api-key' || (!auth && providerId === 'anthropic')) {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  } else headers.Authorization = `Bearer ${key}`;
  return headers;
}

function parseModelIds(payload: unknown): string[] {
  const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const items = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : [];
  return items
    .map((item) => {
      const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      return String(row.id ?? row.name ?? '').replace(/^models\//, '').trim();
    })
    .filter(Boolean);
}

export async function discoverProviderModels(input: {
  providerId?: string;
  baseUrl: string;
  apiKey?: string;
  auth?: LlmProvider['auth'];
  protocol?: LlmProvider['protocol'];
  refresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<DiscoveredModels> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const cacheKey = [input.providerId ?? '', input.baseUrl.trim().replace(/\/+$/, ''), input.protocol ?? ''].join('\u0000');
  const apiKey = input.auth === 'none' ? '' : input.apiKey?.trim() ?? '';
  const entry = cache.get(cacheKey);
  const cached = entry?.apiKey === apiKey && entry.auth === input.auth ? entry : undefined;
  if (!apiKey && input.auth !== 'none') {
    throw new Error('请先填写 API Key；免鉴权服务请将鉴权方式设为“无需鉴权”。');
  }
  if (!input.refresh && cached && Date.now() - cached.cachedAt < MODEL_CACHE_TTL_MS) {
    return { models: cached.models, source: cached.source, cached: true };
  }
  const endpoint = providerModelsEndpoint(input.providerId, input.baseUrl, input.protocol);
  if (!endpoint) {
    throw new Error('请先填写模型服务的 Base URL。');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(endpoint, {
      headers: authHeaders(input.providerId, apiKey, input.auth),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`获取模型列表失败（HTTP ${response.status}）。`);
    }
    const text = await response.text();
    const models = filterTextModels(parseModelIds(JSON.parse(text)));
    if (models.length === 0) throw new Error('服务未返回可用的文本模型。');
    const result = { models, source: 'remote' as const };
    cache.set(cacheKey, { ...result, cachedAt: Date.now(), apiKey, auth: input.auth });
    return { ...result, cached: false };
  } catch (error) {
    if (cached) return { models: cached.models, source: 'remote', cached: true };
    if (controller.signal.aborted) throw new Error('获取模型列表超时。');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function clearProviderModelCache() {
  cache.clear();
}
