import { useMemo, useState } from 'react';
import type { ImageSource } from 'expo-image';

import { getActiveProvider, useTavernStore } from '@/store/tavern-store';
import type { LlmProvider } from '@/types/tavern';
import { providerLogoSource } from '@/constants/provider-logos';

export function useSettingsProviderController() {
  const providers = useTavernStore((state) => state.providers);
  const [editingProviderId, setEditingProviderId] = useState('');
  const providerList = useMemo(
    () => Object.values(providers).sort((left, right) => left.name.localeCompare(right.name)),
    [providers],
  );
  const activeProvider = useMemo(() => getActiveProvider(providers), [providers]);
  const editingProvider = providers[editingProviderId] ?? activeProvider ?? providerList[0];
  const editingProviderLogo = editingProvider ? providerLogoSource(editingProvider.id) : undefined;

  return {
    providers,
    providerList,
    activeProvider,
    editingProvider,
    editingProviderLogo,
    editingProviderId,
    setEditingProviderId,
  } satisfies {
    providers: Record<string, LlmProvider>;
    providerList: LlmProvider[];
    activeProvider?: LlmProvider;
    editingProvider?: LlmProvider;
    editingProviderLogo?: ImageSource;
    editingProviderId: string;
    setEditingProviderId: (id: string) => void;
  };
}
