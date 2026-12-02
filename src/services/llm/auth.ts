import type { ApiSettings } from '@/types/tavern';

export type WireProtocol = NonNullable<ApiSettings['protocol']>;

export function resolveWireProtocol(apiSettings: ApiSettings): WireProtocol {
  if (apiSettings.protocol) return apiSettings.protocol;
  return apiSettings.providerId === 'gemini' || /generativelanguage\.googleapis\.com/i.test(apiSettings.baseUrl)
    ? 'google-generate-content'
    : 'openai-compatible';
}

export function buildLlmHeaders(apiSettings: ApiSettings, protocol: WireProtocol): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = apiSettings.apiKey.trim();
  if (key) {
    if (protocol === 'anthropic-messages' || apiSettings.auth === 'x-api-key') headers['x-api-key'] = key;
    else if (protocol === 'google-generate-content' || apiSettings.auth === 'x-goog-api-key') headers['x-goog-api-key'] = key;
    else headers.Authorization = `Bearer ${key}`;
  }
  if (protocol === 'anthropic-messages') headers['anthropic-version'] = '2023-06-01';
  return headers;
}
