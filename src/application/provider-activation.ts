import type { LlmProvider } from '@/types/tavern';

/** Store a usable key and select it when the current default has no key. */
export function providersWithStoredKey(
  providers: Record<string, LlmProvider>,
  providerId: string,
  apiKey: string,
): Record<string, LlmProvider> {
  const trimmedKey = apiKey.trim();
  const target = providers[providerId];
  const active = Object.values(providers).find((provider) => provider.isActive);
  // No-auth/local providers are usable without a key; a pasted value must not
  // unexpectedly make one the default authenticated lane.
  const shouldActivate = Boolean(trimmedKey) && target?.auth !== 'none' && active && active.id !== providerId && active.auth !== 'none' && !active.apiKey.trim();
  return Object.fromEntries(Object.values(providers).map((provider) => [provider.id, {
    ...provider,
    ...(provider.id === providerId ? { apiKey: trimmedKey } : {}),
    isActive: shouldActivate ? provider.id === providerId : provider.isActive,
  }]));
}
