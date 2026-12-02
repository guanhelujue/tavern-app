import type { ApiSettings } from '@/types/tavern';
import { buildLlmHeaders, type WireProtocol } from './auth';

export type JsonTransportResult = {
  response: Response;
  payload: unknown;
  raw: string;
};

/** Shared non-streaming JSON boundary used by multimodal adapters. */
export async function postJson(
  endpoint: string,
  body: unknown,
  apiSettings: ApiSettings,
  protocol: WireProtocol,
  signal?: AbortSignal,
): Promise<JsonTransportResult> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: buildLlmHeaders(apiSettings, protocol),
    body: JSON.stringify(body),
    signal,
  });
  const raw = await response.text();
  let payload: unknown = null;
  try { payload = raw ? JSON.parse(raw) : null; } catch { /* caller formats provider errors */ }
  return { response, payload, raw };
}
