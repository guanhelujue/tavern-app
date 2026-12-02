/* eslint-disable @typescript-eslint/no-unused-vars */
import type { ContentBanFlags } from '@/constants/content-bans';
import type { ContentScalePreset } from '@/constants/content-scale';
import type { NovelLoreCollection, NovelLoreTypeId } from '@/constants/novel-lore';
import type { NovelMapRecord } from '@/types/novel-map';
import type { ReplyLengthPreset } from '@/constants/reply-length';
import type { ModelCapability } from '@/constants/provider-capabilities';
import type { CharacterAiSummary, CharacterDossierV2 } from '@/types/character-dossier-v2';
import type { CharacterFilingState } from './character-filing';


export type LlmProvider = {
  id: string;
  name: string;
  apiKey: string;
  baseUrl: string;
  selectedModel: string;
  fetchedModels: string[];
  /** Indicates that fetchedModels came from the provider's remote model API. */
  fetchedModelsSource?: 'remote';
  isActive: boolean;
  /** Approximate model context capacity used for prompt budgeting. */
  contextWindowTokens?: number;
  /** 请求协议（默认 openai-compatible）。 */
  protocol?: 'openai-compatible' | 'openai-responses' | 'anthropic-messages' | 'google-generate-content';
  /** 鉴权方式。 */
  auth?: 'none' | 'bearer' | 'x-api-key' | 'x-goog-api-key';
  /** 品牌标记（短字母缩写，展示为 logo 徽标）。 */
  logoMark?: string;
  /** 品牌主色（十六进制）。 */
  accent?: string;
  /** 目录默认 Base URL（新增厂商时的参考）。 */
  defaultBaseUrl?: string;
  /** Per-model transport controls. Kept separate from the global defaults. */
  modelSettings?: Record<string, ProviderModelSettings>;
};

export type ProviderModelSettings = {
  /** Explicit stream preference for this model; omitted = use global default. */
  streamingEnabled?: boolean;
  /** User choice, including models absent from the built-in capability catalog. */
  thinkingEnabled?: boolean;
  /** Request parameter used by an OpenAI-compatible proxy. */
  thinkingParameter?: 'auto' | 'thinking' | 'enable_thinking' | 'reasoning_effort' | 'none';
};

/** User-defined writing styles managed in system settings. */
export type WritingStyleTemplate = {
  id: string;
  name: string;
  prompt: string;
};

/** Optional NSFW-only body / kink notes on a cast card. */
export type NovelCastCharacterPrivacy = {
  /** 性器官（阴茎/阴蒂/阴道，及口腔、后庭等；旧 penis/clitoris 会迁移合并至此） */
  genitals?: string;
  /** 胸部 */
  chest?: string;
  /** 敏感带 */
  erogenousZones?: string;
  /** 气味 */
  scent?: string;
  /** 性癖 / XP */
  xp?: string;
  /** 自慰习惯 */
  masturbationHabits?: string;
  /** 禁忌 / 雷点 */
  taboo?: string;
};

export type WritingMod = {
  id: string;
  name: string;
  content: string;
  /** Missing only in legacy single-selection saves. */
  enabled?: boolean;
};

/** Global writing defaults and independent MOD extensions. */
export type ContentStyleSettings = {
  /** Prefill for new novels; empty = leave writing style blank. */
  defaultWritingStyle: string;
  /** @deprecated Legacy migration field; ignored by UI/prompts. */
  nsfwEnabled?: boolean;
  /** @deprecated Legacy migration field; ignored by UI/prompts. */
  nsfwPrompt?: string;
  /** Legacy compatibility summary; individual MOD enabled flags are authoritative. */
  modEnabled?: boolean;
  modPrompt?: string;
  modLibrary?: WritingMod[];
  /** Legacy single-selection migration only. */
  selectedModId?: string;
  /** Used only for extracting a MOD, never injected into story generation. */
  modExtractionPrompt?: string;
  /**
   * Legacy soft scale preset — kept for persist migrate only; ignored by UI/prompts.
   * @deprecated
   */
  contentScalePreset: ContentScalePreset;
  /**
   * Legacy ban flags — kept for persist migrate only; ignored by UI/prompts.
   * @deprecated
   */
  bans: ContentBanFlags;
};

/** Wire protocols supported by the independent image-generation client. */
export type ImageProviderProtocol =
  | 'auto'
  | 'comfyui'
  | 'google-generate-content'
  | 'openai-compatible'
  | 'openai-images'
  | 'openai-responses-image';

/** Authentication modes supported by the independent image-generation client. */
export type ImageProviderAuth = 'auto' | 'bearer' | 'x-api-key' | 'x-goog-api-key' | 'none';

/** Independent image-generation provider/model selection. */
export type ImageProviderConfig = {
  id: string;
  name: string;
  apiKey: string;
  baseUrl: string;
  modelId: string;
  protocol?: ImageProviderProtocol;
  auth?: ImageProviderAuth;
  logoMark?: string;
  accent?: string;
};

/** Independent image-provider credentials and model selection. */
export type ImageGenerationSettings = {
  providerId: string;
  providers: Record<string, ImageProviderConfig>;
  /** Optional per-scene defaults. Empty values fall back to providerId/modelId. */
  publicProviderId?: string;
  publicModelId?: string;
  privateProviderId?: string;
  privateModelId?: string;
};

export type GenerationSettings = {
  temperature: number;
  /** Chat / novel dialogue completion budget. */
  maxTokens: number;
  /** Whether the main chat should disable DeepSeek V4-class thinking. */
  thinkingDisabled: boolean;
  /** Novel create-page「AI 创作」JSON generation budget (separate from chat). */
  novelCreateMaxTokens: number;
  /** Budget for short/long-term memory compress/merge (Memory agent lane). */
  memoryMaxTokens: number;
  /**
   * Max chars of novel txt sent when extracting【文风】from a sample
   * (stratified windows within this budget). Clamped ~2k–100k.
   */
  writingStyleSampleMaxChars: number;
  /**
   * Optional provider for background tasks (Memory / create AI / suggested routes).
   * Empty = fall back to the global default provider.
   */
  utilityProviderId: string;
  /**
   * Optional background model id. Empty = fall back to that provider's
   * (or the global default's) selected model.
   */
  utilityModelId: string;
  /**
   * Optional provider for the shared collaboration lane (Direct / Character / Editor).
   * Empty = fall back to the background lane.
   */
  collaborationProviderId: string;
  /**
   * Optional model for the shared collaboration lane.
   * Empty = fall back to the selected background model.
   */
  collaborationModelId: string;
  /** Independent model routes for each AI surface. Empty entries follow the purpose lane. */
  taskModelBindings?: Partial<Record<AiTaskId, AgentModelBinding>>;
  /**
   * @deprecated Kept only so older persisted settings can be migrated. New code
   * should use taskModelBindings for function-specific model choices.
   */
  agentModelBindings?: Partial<Record<NovelAgentId, AgentModelBinding>>;
  contextWindowMessages: number;
  streamingEnabled: boolean;
  /** Request timeout in seconds (P7). */
  requestTimeoutSeconds: number;
  /** Extra attempts after the first failure (0–5). */
  requestRetryCount: number;
  /**
   * When true: full outgoing messages dump to Metro/Expo terminal +「查看上次请求」snapshot.
   * When false: one-line digest only in the terminal.
   */
  debugPromptInspectorEnabled: boolean;
  /** @deprecated Legacy short/normal/long setting retained for old persisted data only. */
  replyLengthPreset: ReplyLengthPreset;
  /** When a writing-model response hits a provider length limit, auto-continue once and append. */
  continuationOnTruncation: boolean;
};

/** Agents that can participate in the novel writing workflow. */
export type NovelAgentId =
  | 'direct'
  | 'character'
  | 'narrator'
  | 'editor'
  | 'memory';

export type AiTaskId =
  | 'writing' | 'inspiration' | 'creation' | 'character' | 'outline'
  | 'world' | 'review' | 'analysis' | 'style' | 'prompt';

/** Provider/model selection for one novel workflow agent. */
export type AgentModelBinding = {
  providerId: string;
  modelId: string;
};

/** Resolved request config used by the LLM client. */
export type ApiSettings = {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Resolved provider id. */
  providerId?: string;
  /** Resolved provider display name. */
  providerName?: string;
  /** Resolved wire protocol and authentication mode for the selected provider. */
  protocol?: LlmProvider['protocol'];
  auth?: LlmProvider['auth'];
  /** Static capability metadata for the resolved model. */
  modelCapability?: ModelCapability;
  temperature: number;
  maxTokens: number;
  /** Provider context capacity, excluding output budget and safety reserve. */
  contextWindowTokens?: number;
  contextWindowMessages: number;
  streamingEnabled: boolean;
  requestTimeoutMs: number;
  requestRetryCount: number;
  debugPromptInspectorEnabled: boolean;
  replyLengthPreset: ReplyLengthPreset;
  /** Propagated from generation settings; applies to writing-model requests. */
  continuationOnTruncation: boolean;
  /**
   * When true, DeepSeek V4-class models skip chain-of-thought
   * (`thinking: { type: "disabled" }`). Memory / utility side jobs set this.
   */
  thinkingDisabled?: boolean;
  /** Preserves an explicit user choice for models unknown to the capability catalog. */
  thinkingConfigured?: boolean;
  thinkingParameter?: ProviderModelSettings['thinkingParameter'];
};

export type OpenAIChatRole = 'system' | 'user' | 'assistant';

export type OpenAIChatMessage = {
  role: OpenAIChatRole;
  content: string;
};

