/* eslint-disable @typescript-eslint/no-unused-vars */
import type { ContentBanFlags } from '@/constants/content-bans';
import type { ContentScalePreset } from '@/constants/content-scale';
import type { NovelLoreCollection, NovelLoreTypeId } from '@/constants/novel-lore';
import type { NovelMapRecord } from '@/types/novel-map';
import type { ReplyLengthPreset } from '@/constants/reply-length';
import type { ModelCapability } from '@/constants/provider-capabilities';
import type { CharacterAiSummary, CharacterDossierV2 } from '@/types/character-dossier-v2';
import type { CharacterFilingState } from './character-filing';
import type {
  ISODateString,
  EntityTimestamps,
  SessionCustomConfig,
  NovelConversation,
  NovelSaveSlot,
  NovelSlotBook,
} from './session';
import type {
  LlmProvider,
  ProviderModelSettings,
  WritingStyleTemplate,
  NovelCastCharacterPrivacy,
  WritingMod,
  ContentStyleSettings,
  ImageProviderProtocol,
  ImageProviderAuth,
  ImageProviderConfig,
  ImageGenerationSettings,
  GenerationSettings,
  NovelAgentId,
  AiTaskId,
  AgentModelBinding,
  ApiSettings,
  OpenAIChatRole,
  OpenAIChatMessage,
} from './provider';
import type {
  NovelCastCharacter,
  NovelCharacterWorkspace,
  NovelCharacterDossier,
  NovelLoreEntry,
  NovelRelationGraph,
} from './character';
import type {
  NovelChapter,
  NovelChapterAudit,
  NovelForeshadowing,
} from './chapter';
import type {
  NovelOutline,
  NovelOutlineVersion,
  NovelOutlineProposal,
  NovelCreationBlueprint,
  NovelProjectBrief,
  NovelDialogueSample,
  NovelStyleFeature,
  NovelContinuationStats,
  NovelContinuationSettings,
  NovelChapterBackup,
} from './novel-writing';
import type { NovelSceneState, NovelStoryAnalysis, NovelStoryFactProjection } from './story-state';
import type {
  NovelForecast,
  NovelContinuationPlan,
  NovelContinuationBranch,
  NovelGenerationJob,
  NovelStorySnapshot,
  NovelRewriteAudit,
} from './continuation';

// Compatibility barrel: domain modules own the session/provider contracts while
// existing imports from `types/tavern` remain source-compatible.
export type * from './session';
export type * from './provider';
export type * from './character';
export type * from './chapter';
export type * from './novel-writing';
export type * from './story-state';
export type * from './continuation';
export type * from './novel';

export type { ContentBanFlags, ContentScalePreset, NovelLoreCollection, NovelLoreTypeId, ReplyLengthPreset, NovelMapRecord };
