import { createDefaultSessionConfigFields } from '@/constants/session-config';
import type { Message, Novel, NovelConversation, NovelSlotBook } from '@/types/tavern';
import { normalizeNovelConversation } from '@/utils/session-config';

export function createEmptyNovelConversation(
  novelId: string,
  title: string,
  timestamp: string,
): NovelConversation {
  return normalizeNovelConversation({
    id: `${novelId}-conversation`,
    novelId,
    title,
    memory: '',
    longTermMemory: '',
    midTermMemories: [],
    shortTermMemories: [],
    lastMessageAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...createDefaultSessionConfigFields(),
  });
}

type RetiredWorldSession = { messages: Message[]; meta: NovelConversation };

type RetiredWorldMigrationState = {
  novels?: Novel[];
  novelConversations?: Record<string, Message[]>;
  novelConversationMeta?: Record<string, NovelConversation>;
  novelWorldSessions?: Record<string, RetiredWorldSession>;
};

export function retiredActiveWorldId(novel: Novel): string | undefined {
  const archive = novel.quickTravel;
  if (!archive) return undefined;
  const worlds = Array.isArray(archive.worlds) ? archive.worlds : [];
  const id = worlds.find((world) => world?.id === archive.activeWorldId)?.id
    ?? worlds[0]?.id ?? archive.activeWorldId;
  return typeof id === 'string' && id && id !== 'legacy' ? id : undefined;
}

/**
 * Move the last pre-workbench world session layout into the ordinary novel
 * session namespace. This is deliberately one-shot and never mutates the
 * novel/quick-travel archive itself.
 */
export function migrateRetiredWorldSessions<T extends RetiredWorldMigrationState>(
  persisted: T,
  web: boolean,
) {
  const novels = persisted.novels ?? [];
  const conversations = { ...(persisted.novelConversations ?? {}) };
  const metas = { ...(persisted.novelConversationMeta ?? {}) };
  const sessions = { ...(persisted.novelWorldSessions ?? {}) };

  for (const novel of novels) {
    const activeWorldId = retiredActiveWorldId(novel);
    if (!activeWorldId) continue;

    const activeKey = `${novel.id}::${activeWorldId}`;
    const parked = sessions[novel.id];
    const liveMessages = conversations[novel.id];
    const liveMeta = metas[novel.id];
    const empty = () => createEmptyNovelConversation(novel.id, novel.name, novel.createdAt || '1970-01-01T00:00:00.000Z');

    if (web) {
      if (liveMessages || liveMeta) {
        sessions[activeKey] = {
          // The live root cache is authoritative for the active world. It may
          // be newer than an already archived active-world cache.
          messages: liveMessages ?? sessions[activeKey]?.messages ?? [],
          meta: liveMeta ?? sessions[activeKey]?.meta ?? empty(),
        };
      }
      conversations[novel.id] = parked?.messages ?? [];
      metas[novel.id] = parked?.meta ?? empty();
      delete sessions[novel.id];
      continue;
    }

    // Native reads durable legacy metadata from SQLite. Do not let a web
    // cache or an old active-world meta timestamp win that merge.
    metas[novel.id] = { ...(parked?.meta ?? empty()), updatedAt: '1970-01-01T00:00:00.000Z' };
  }

  return {
    ...persisted,
    novelConversations: web ? conversations : {},
    novelConversationMeta: metas,
    novelWorldSessions: web ? sessions : {},
  };
}

function stripNovelRequestRuntimeMeta(meta: NovelConversation): NovelConversation {
  const {
    activeRequestId: _activeRequestId,
    requestStatus: _requestStatus,
    lastRequestError: _lastRequestError,
    agentStage: _agentStage,
    ...persistent
  } = meta;
  return persistent;
}

const NOVEL_BODY_PERSISTENCE_KEYS = [
  'chapters',
  'chapterBackups',
  'audits',
  'novelStoryAnalysis',
  'novelStoryFacts',
  'novelForecasts',
  'novelContinuationPlans',
  'novelBranches',
  'novelGenerationJobs',
  'novelStorySnapshots',
  'novelRewriteAudits',
] as const;

function stripCastBiographies(cast: Novel['cast'] | undefined): Novel['cast'] | undefined {
  return cast?.map(({ biographies: _biographies, ...character }) => character);
}

/** Human-only long-form biographies live in their own storage collection. */
export function stripNovelCharacterBiographiesForPersistence(novel: Novel): Novel {
  return {
    ...novel,
    cast: stripCastBiographies(novel.cast) ?? [],
  };
}

/** Native cache and import journals defer to the archive tables after handoff. */
export function stripNovelBodyForPersistence(novel: Novel, loreInDatabase = true): Novel {
  const next = stripNovelCharacterBiographiesForPersistence(novel);
  for (const key of NOVEL_BODY_PERSISTENCE_KEYS) {
    delete next[key];
  }
  if (loreInDatabase) {
    const snapshot = next as Partial<Novel> & { nativeLoreInDatabase?: boolean };
    delete snapshot.loreEntries;
    delete snapshot.loreMaps;
    snapshot.nativeLoreInDatabase = true;
  }
  return next;
}

export function stripConversationForPersistence(meta: NovelConversation): NovelConversation {
  return {
    ...stripNovelRequestRuntimeMeta(meta),
    memory: '',
    longTermMemory: '',
    midTermMemories: [],
    shortTermMemories: [],
    memoryStale: false,
  };
}

export function stripSlotMessagesForPersistence(book: NovelSlotBook): NovelSlotBook {
  return {
    ...book,
    slots: book.slots.map((slot) => ({ ...slot, snapshotVersion: undefined, messages: [] })),
    previousSnapshot: book.previousSnapshot
      ? { ...book.previousSnapshot, snapshotVersion: undefined, messages: [] }
      : null,
  };
}
