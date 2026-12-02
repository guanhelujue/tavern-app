import { retryNovelCommands } from '@/application/novel-command';
import {
createImageProvider,
normalizeImageGenerationSettings
} from '@/constants/image-models';
import { modelIdsEqual } from '@/constants/provider-capabilities';
import { createEmptyProvider,DEFAULT_PROVIDERS } from '@/constants/providers';
import { normalizeAppearanceSettings,normalizeContentStyleSettings,normalizeExportSettings,normalizeNovelPromptDefaults } from '@/store/novel-normalization';
import {
loadImageProviderSecrets,
loadProviderSecrets,
removeImageProviderApiKey,
removeProviderApiKey,
saveImageProviderApiKey,
saveProviderApiKey,
} from '@/services/provider-secrets';
import {
ensureActiveProvider,
normalizeGenerationSettings
} from '@/store/tavern-store-api-settings';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import { providersWithStoredKey } from './provider-activation';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] };
export function createSettingsActions(context: Context): Pick<TavernActions, 'addProvider' | 'updateProvider' | 'setProviderApiKey' | 'removeProvider' | 'setActiveProvider' | 'setProviderFetchedModels' | 'setProviderSelectedModel' | 'updateProviderModelSettings' | 'updateGenerationSettings' | 'updateImageGenerationSettings' | 'addImageProvider' | 'updateImageProvider' | 'setImageProviderApiKey' | 'removeImageProvider' | 'updateAppearanceSettings' | 'updateExportSettings' | 'updateNovelPromptDefaults' | 'updateContentStyleSettings' | 'hydrateProviderSecrets' | 'retryNovelPersistence' | 'setHasHydrated'> {
  const { get, set,  } = context;
  return {
addProvider: (input) => {
        const provider = createEmptyProvider(input);

        set((state) => ({
          providers: {
            ...state.providers,
            [provider.id]: {
              ...provider,
              isActive: Object.keys(state.providers).length === 0,
            },
          },
        }));

        if (provider.apiKey.trim()) {
          void saveProviderApiKey(provider.id, provider.apiKey.trim()).catch(() => undefined);
        }

        return provider.id;
      },
updateProvider: (providerId, updates) =>
        set((state) => {
          const current = state.providers[providerId];

          if (!current) {
            return state;
          }

          if (typeof updates.apiKey === 'string') {
            void saveProviderApiKey(providerId, updates.apiKey).catch(() => {
              set({
                providerSecretsWarning:
                  'SecureStore 写入失败；API Key 只保留在本次会话，不会写入持久化状态。',
              });
            });
          }

          const nextApiKey = typeof updates.apiKey === 'string' ? updates.apiKey.trim() : current.apiKey;
          const nextProviders = providersWithStoredKey(state.providers, providerId, nextApiKey);
          nextProviders[providerId] = { ...nextProviders[providerId], ...updates, apiKey: nextApiKey };
          return {
            providers: nextProviders,
          };
        }),
setProviderApiKey: (providerId, apiKey) => {
        void saveProviderApiKey(providerId, apiKey).catch(() => {
          set({
            providerSecretsWarning:
              'SecureStore 写入失败；API Key 只保留在本次会话，不会写入持久化状态。',
          });
        });
        set((state) => {
          const current = state.providers[providerId];
          if (!current) {
            return state;
          }
          const trimmedKey = apiKey.trim();
          return {
            providers: providersWithStoredKey(state.providers, providerId, trimmedKey),
          };
        });
      },
removeProvider: (providerId) =>
        set((state) => {
          void removeProviderApiKey(providerId).catch(() => undefined);
          const { [providerId]: _removed, ...remaining } = state.providers;
          const nextProviders = ensureActiveProvider(remaining);
          return {
            providers:
              Object.keys(nextProviders).length > 0 ? nextProviders : { ...DEFAULT_PROVIDERS },
            generationSettings: normalizeGenerationSettings(
              state.generationSettings.utilityProviderId === providerId ||
                state.generationSettings.collaborationProviderId === providerId
                ? {
                    ...state.generationSettings,
                    ...(state.generationSettings.utilityProviderId === providerId
                      ? { utilityProviderId: '', utilityModelId: '' }
                      : {}),
                    ...(state.generationSettings.collaborationProviderId === providerId
                      ? { collaborationProviderId: '', collaborationModelId: '' }
                      : {}),
                  }
                : state.generationSettings,
            ),
          };
        }),
setActiveProvider: (providerId) =>
        set((state) => {
          if (!state.providers[providerId]) {
            return state;
          }

          return {
            providers: Object.fromEntries(
              Object.values(state.providers).map((provider) => [
                provider.id,
                {
                  ...provider,
                  isActive: provider.id === providerId,
                },
              ]),
            ),
          };
        }),
setProviderFetchedModels: (providerId, models) =>
        set((state) => {
          const current = state.providers[providerId];

          if (!current) {
            return state;
          }

          const selectedModel =
            current.selectedModel && models.some((model) => modelIdsEqual(model, current.selectedModel))
              ? current.selectedModel
              : (models[0] ?? '');

          return {
            providers: {
              ...state.providers,
              [providerId]: {
                ...current,
                fetchedModels: models,
                fetchedModelsSource: 'remote',
                selectedModel,
              },
            },
          };
        }),
setProviderSelectedModel: (providerId, modelId) =>
        set((state) => {
          const current = state.providers[providerId];

          if (!current) {
            return state;
          }

          return {
            providers: {
              ...state.providers,
              [providerId]: {
                ...current,
                selectedModel: modelId.trim(),
              },
            },
          };
        }),
updateProviderModelSettings: (providerId, modelId, settings) =>
        set((state) => {
          const current = state.providers[providerId];
          const normalizedModelId = modelId.trim();
          if (!current || !normalizedModelId) {
            return state;
          }

          return {
            providers: {
              ...state.providers,
              [providerId]: {
                ...current,
                modelSettings: {
                  ...(current.modelSettings ?? {}),
                  [normalizedModelId]: {
                    ...(current.modelSettings?.[normalizedModelId] ?? {}),
                    ...settings,
                  },
                },
              },
            },
          };
        }),
updateGenerationSettings: (settings) =>
        set((state) => ({
          generationSettings: normalizeGenerationSettings({
            ...state.generationSettings,
            ...settings,
          }),
        })),
updateImageGenerationSettings: (settings) =>
        set((state) => ({
          imageGenerationSettings: normalizeImageGenerationSettings({
            ...state.imageGenerationSettings,
            ...settings,
          }),
        })),
addImageProvider: (input) => {
        const provider = createImageProvider(input);
        set((state) => ({
          imageGenerationSettings: {
            ...state.imageGenerationSettings,
            providerId: state.imageGenerationSettings.providerId || provider.id,
            providers: {
              ...state.imageGenerationSettings.providers,
              [provider.id]: provider,
            },
          },
        }));
        if (provider.apiKey.trim()) {
          void saveImageProviderApiKey(provider.id, provider.apiKey.trim()).catch(() => undefined);
        }
        return provider.id;
      },
updateImageProvider: (providerId, updates) =>
        set((state) => {
          const current = state.imageGenerationSettings.providers[providerId];
          if (!current) return state;
          if (typeof updates.apiKey === 'string') {
            void saveImageProviderApiKey(providerId, updates.apiKey).catch(() => {
              set({
                providerSecretsWarning:
                  'SecureStore 写入失败；图像 API Key 只保留在本次会话，不会写入持久化状态。',
              });
            });
          }
          const prev = state.imageGenerationSettings;
          const nextModelId = typeof updates.modelId === 'string' ? updates.modelId.trim() : current.modelId;
          const modelChanged = typeof updates.modelId === 'string' && nextModelId !== current.modelId;
          return {
            imageGenerationSettings: {
              ...prev,
              ...(modelChanged && prev.publicProviderId === providerId && (!prev.publicModelId || prev.publicModelId === current.modelId) ? { publicModelId: nextModelId } : {}),
              ...(modelChanged && prev.privateProviderId === providerId && (!prev.privateModelId || prev.privateModelId === current.modelId) ? { privateModelId: nextModelId } : {}),
              providers: {
                ...prev.providers,
                [providerId]: {
                  ...current,
                  ...updates,
                  id: providerId,
                  apiKey: typeof updates.apiKey === 'string' ? updates.apiKey.trim() : current.apiKey,
                },
              },
            },
          };
        }),
setImageProviderApiKey: (providerId, apiKey) => {
        void saveImageProviderApiKey(providerId, apiKey).catch(() => {
          set({
            providerSecretsWarning:
              'SecureStore 写入失败；图像 API Key 只保留在本次会话，不会写入持久化状态。',
          });
        });
        set((state) => {
          const current = state.imageGenerationSettings.providers[providerId];
          if (!current) return state;
          return {
            imageGenerationSettings: {
              ...state.imageGenerationSettings,
              providers: {
                ...state.imageGenerationSettings.providers,
                [providerId]: { ...current, apiKey: apiKey.trim() },
              },
            },
          };
        });
      },
removeImageProvider: (providerId) =>
        set((state) => {
          void removeImageProviderApiKey(providerId).catch(() => undefined);
          const prev = state.imageGenerationSettings;
          const { [providerId]: _removed, ...remaining } = prev.providers;
          const nextProviderId =
            prev.providerId === providerId
              ? Object.keys(remaining)[0] ?? ''
              : prev.providerId;
          return {
            imageGenerationSettings: normalizeImageGenerationSettings({
              ...prev,
              providerId: nextProviderId,
              providers: remaining,
            }),
          };
        }),
updateAppearanceSettings: (settings) =>
        set((state) => ({
          appearanceSettings: normalizeAppearanceSettings({
            ...state.appearanceSettings,
            ...settings,
          }),
        })),
updateExportSettings: (settings) =>
        set((state) => ({
          exportSettings: normalizeExportSettings({
            ...state.exportSettings,
            ...settings,
          }),
        })),
updateNovelPromptDefaults: (settings) =>
        set((state) => ({
          novelPromptDefaults: normalizeNovelPromptDefaults({
            ...state.novelPromptDefaults,
            ...settings,
          }),
        })),
updateContentStyleSettings: (settings) =>
        set((state) => ({
          contentStyleSettings: normalizeContentStyleSettings({
            ...state.contentStyleSettings,
            ...settings,
            bans:
              settings.bans === undefined
                ? state.contentStyleSettings.bans
                : { ...state.contentStyleSettings.bans, ...settings.bans },
          }),
        })),
hydrateProviderSecrets: async () => {
        const current = get();
        try {
          const [secrets, imageSecrets] = await Promise.all([
            loadProviderSecrets(current.providers),
            loadImageProviderSecrets(current.imageGenerationSettings.providers),
          ]);
          set((state) => ({
            providers: Object.fromEntries(
              Object.values(state.providers).map((provider) => [
                provider.id,
                {
                  ...provider,
                  apiKey: provider.apiKey.trim() || secrets.providerKeys[provider.id] || '',
                },
              ]),
            ),
            imageGenerationSettings: {
              ...state.imageGenerationSettings,
              providers: Object.fromEntries(
                Object.values(state.imageGenerationSettings.providers).map((provider) => [
                  provider.id,
                  {
                    ...provider,
                    apiKey: provider.apiKey.trim() || imageSecrets.providerKeys[provider.id] || '',
                  },
                ]),
              ),
            },
            providerSecretsWarning: secrets.warning ?? imageSecrets.warning ?? '',
          }));
        } catch {
          // Never reinsert a legacy key into persisted state when SecureStore
          // fails. The UI can still edit a memory-only key for this session.
          set((state) => ({
            providers: Object.fromEntries(
              Object.values(state.providers).map((provider) => [
                provider.id,
                { ...provider, apiKey: '' },
              ]),
            ),
            imageGenerationSettings: {
              ...state.imageGenerationSettings,
              providers: Object.fromEntries(
                Object.values(state.imageGenerationSettings.providers).map((provider) => [
                  provider.id,
                  { ...provider, apiKey: '' },
                ]),
              ),
            },
            providerSecretsWarning:
              'SecureStore 当前不可用；API Key 只保留在本次会话，不会写入导出或 Zustand 持久化数据。',
          }));
        }
      },
retryNovelPersistence: retryNovelCommands,
setHasHydrated: (hasHydrated) => set({ hasHydrated })
  };
}
