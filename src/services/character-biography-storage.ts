import { runNovelRequest } from './novel-coordinator';
import { deleteWebBiographies, readWebBiographies, writeWebBiographies, migrateWebBiographyCollections, replaceWebBiographyCollections } from './web-novel-repository';
import { Platform } from 'react-native';

import { getAppDatabase } from '@/db/database';
import {
  deleteCharacterBiographies as deleteCharacterBiographiesFromDatabase,
  deleteNovelBiographies as deleteNovelBiographiesFromDatabase,
  listCharacterBiographies,
  replaceCharacterBiographies,
} from '@/db/repositories/character-biographies';
import { ensureNovelExists } from '@/db/repositories/novels';
import { runDatabaseWrite } from '@/db/transaction';
import { createIndexedDbStateStorage } from '@/services/novel-persistence-gate';
import type { NovelCharacterBiography } from '@/types/tavern';

type BiographyOwner = {
  novelId: string;
  characterId: string;
};

const WEB_KEY_PREFIX = 'character-biographies-v1';
const webStorage = Platform.OS === 'web' ? createIndexedDbStateStorage() : null;
const migrations = new Map<string, Promise<void>>();
function migrateWebCollections(novelId: string, characterId?: string) {
  const running = migrations.get(novelId);
  if (running) return running;
  const task = (async () => {
    const index = await readWebIndex(novelId);
    const ids = [...new Set([...index, ...(characterId ? [characterId] : [])])];
    const collections: Record<string, NovelCharacterBiography[]> = {};
    for (const id of ids) {
      const raw = await webStorage!.getItem(ownerKey({ novelId, characterId: id }));
      if (raw) collections[id] = normalizeCharacterBiographies(JSON.parse(raw));
    }
    await migrateWebBiographyCollections(novelId, collections);
  })();
  migrations.set(novelId, task);
  void task.catch(() => { migrations.delete(novelId); });
  return task;
}

function ownerKey({ novelId, characterId }: BiographyOwner) {
  return `${WEB_KEY_PREFIX}:${encodeURIComponent(novelId)}:${encodeURIComponent(characterId)}`;
}

function novelIndexKey(novelId: string) {
  return `${WEB_KEY_PREFIX}:index:${encodeURIComponent(novelId)}`;
}

export function normalizeCharacterBiographies(value: unknown): NovelCharacterBiography[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const biographies: NovelCharacterBiography[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const content = typeof raw.content === 'string' ? raw.content.trim() : '';
    if (!content) continue;
    const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
    const id = rawId || `biography-${Date.now()}-${biographies.length}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const createdAt = typeof raw.createdAt === 'string' && raw.createdAt.trim()
      ? raw.createdAt
      : new Date().toISOString();
    biographies.push({
      id,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '未命名小传',
      request: typeof raw.request === 'string' ? raw.request.trim() : '',
      content,
      createdAt,
      updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt
        : createdAt,
    });
  }
  return biographies;
}

async function readWebIndex(novelId: string): Promise<string[]> {
  const raw = await webStorage?.getItem(novelIndexKey(novelId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : [];
  } catch {
    throw new Error(`作品 ${novelId} 的旧小传索引已损坏。`);
  }
}

export async function loadCharacterBiographies(
  owner: BiographyOwner,
): Promise<NovelCharacterBiography[]> {
  return runNovelRequest(owner.novelId, 'biographies', async () => {
  if (Platform.OS === 'web') {
    await migrateWebCollections(owner.novelId, owner.characterId);
    return (await readWebBiographies(owner.novelId, owner.characterId)) ?? [];
  }
  const db = await getAppDatabase();
  return normalizeCharacterBiographies(
    await listCharacterBiographies(db, owner.novelId, owner.characterId),
  );

  });
}

export async function saveCharacterBiographies(
  owner: BiographyOwner,
  value: unknown,
): Promise<void> {
  return runNovelRequest(owner.novelId, 'biographies', async () => {
  const entries = normalizeCharacterBiographies(value);
  if (Platform.OS === 'web') {
    await migrateWebCollections(owner.novelId, owner.characterId);
    return writeWebBiographies(owner.novelId, owner.characterId, entries);
  }
  const db = await getAppDatabase();
  await runDatabaseWrite(db, async (transaction) => {
    await ensureNovelExists(transaction, owner.novelId);
    await replaceCharacterBiographies(transaction, owner.novelId, owner.characterId, entries);
  });

  });
}

export async function deleteCharacterBiographyCollection(owner: BiographyOwner): Promise<void> {
  return runNovelRequest(owner.novelId, 'biographies', async () => {
  if (Platform.OS === 'web') {
    await migrateWebCollections(owner.novelId, owner.characterId);
    return deleteWebBiographies(owner.novelId, owner.characterId);
  }
  const db = await getAppDatabase();
  await runDatabaseWrite(db, (transaction) => deleteCharacterBiographiesFromDatabase(transaction, owner.novelId, owner.characterId));

  });
}

export async function deleteNovelBiographyCollections(novelId: string): Promise<void> {
  if (Platform.OS === 'web') {
    await migrateWebCollections(novelId);
    return deleteWebBiographies(novelId);
  }
  const db = await getAppDatabase();
  await runDatabaseWrite(db, (transaction) => deleteNovelBiographiesFromDatabase(transaction, novelId));
}

export async function loadNovelBiographyCollections(
  novelId: string,
  characterIds: string[],
): Promise<Record<string, NovelCharacterBiography[]>> {
  const rows = await Promise.all(characterIds.map(async (characterId) => [
    characterId,
    await loadCharacterBiographies({ novelId, characterId }),
  ] as const));
  return Object.fromEntries(rows.filter(([, entries]) => entries.length));
}

export async function replaceNovelBiographyCollections(
  novelId: string,
  collections: Record<string, NovelCharacterBiography[]> | undefined,
): Promise<void> {
  return runNovelRequest(novelId, 'biographies', async () => {
  if (Platform.OS === 'web') {
    await migrateWebCollections(novelId);
    return replaceWebBiographyCollections(novelId, collections ?? {});
  }
  await runDatabaseWrite(await getAppDatabase(), async (tx) => {
    await ensureNovelExists(tx, novelId);
    await deleteNovelBiographiesFromDatabase(tx, novelId);
    for (const [characterId, entries] of Object.entries(collections ?? {})) {
      await replaceCharacterBiographies(tx, novelId, characterId, entries);
    }
  });

  });
}
