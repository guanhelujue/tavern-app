import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';

import { getAppDatabase } from '@/db/database';
import { deleteChapter, upsertChapter } from '@/db/repositories/chapters';
import { deleteNovel, ensureNovelExists, getNovel, upsertNovel } from '@/db/repositories/novels';
import { serializeChapterMetadata, serializeNovelMetadata } from '@/db/novel-metadata';
import { saveNovelStateDocuments, NOVEL_STATE_COLLECTIONS, type CollectionKey } from '@/db/repositories/novel-state-documents';
import { replaceNovelLore } from '@/db/repositories/novel-lore';
import { markMemoriesStaleByChapter } from '@/db/repositories/memories';
import { markStoryFactsStaleByChapter } from '@/db/repositories/story-facts';
import { runDatabaseWrite } from '@/db/transaction';
import type { Novel, NovelChapter } from '@/types/tavern';


function asRecord(value: unknown) {
  return value as Record<string, unknown>;
}

function chapterRow(novelId: string, chapter: NovelChapter) {
  return {
    id: chapter.id,
    novelId,
    chapterIndex: chapter.index,
    title: chapter.title,
    content: chapter.content,
    status: chapter.status,
    createdAt: chapter.createdAt,
    updatedAt: chapter.updatedAt,
    jsonExtra: serializeChapterMetadata(asRecord(chapter)),
  };
}

/** Apply only explicitly changed metadata fields to the newest row in this transaction. */
export async function writeNovelMetadataInDatabase(transaction: SQLiteDatabase, novel: Novel, includeLore = true, previous?: Novel) {
  const existing = await getNovel(transaction, novel.id);
  const candidate = JSON.parse(serializeNovelMetadata(asRecord(novel), { includeLore: false })) as Record<string, unknown>;
  const before = previous ? JSON.parse(serializeNovelMetadata(asRecord(previous), { includeLore: false })) as Record<string, unknown> : undefined;
  const stored = existing ? JSON.parse(existing.jsonExtra) as Record<string, unknown> : {};
  const merged = existing && before ? { ...stored } : candidate;
  if (existing && before) for (const field of new Set([...Object.keys(before), ...Object.keys(candidate)])) {
    if (JSON.stringify(before[field]) === JSON.stringify(candidate[field])) continue;
    if (field in candidate) merged[field] = candidate[field]; else delete merged[field];
  }
  const analysisChanged = !previous || novel.novelStoryAnalysis !== previous.novelStoryAnalysis;
  const jsonExtra = JSON.stringify(merged);
  if (!existing || jsonExtra !== existing.jsonExtra || analysisChanged || (novel.canonRevision ?? 0) > (existing.canonRevision ?? 0)) await upsertNovel(transaction, {
    id: novel.id,
    name: String(merged.name ?? novel.name), worldName: String(merged.worldName ?? novel.worldName),
    worldEra: String(merged.worldEra ?? novel.worldEra), worldConflict: String(merged.worldConflict ?? novel.worldConflict),
    worldTone: String(merged.worldTone ?? novel.worldTone), writingStyle: String(merged.writingStyle ?? novel.writingStyle),
    createdAt: existing?.createdAt ?? novel.createdAt, updatedAt: novel.updatedAt,
    jsonExtra,
    storyAnalysisJson: analysisChanged ? (novel.novelStoryAnalysis ? JSON.stringify(novel.novelStoryAnalysis) : '') : existing?.storyAnalysisJson ?? '',
    canonRevision: novel.canonRevision ?? existing?.canonRevision ?? 0,
    storageRevision: (existing?.storageRevision ?? 0) + 1,
    aggregateSchemaVersion: 1,
  });
  if ((existing?.canonRevision ?? 0) <= (novel.canonRevision ?? 0)) {
    const dirty = (Object.keys(NOVEL_STATE_COLLECTIONS) as CollectionKey[]).filter((key) => !previous || previous[key] !== novel[key]);
    await saveNovelStateDocuments(transaction, novel, dirty);
  }
  if (includeLore && (!previous || previous.loreEntries !== novel.loreEntries || previous.loreMaps !== novel.loreMaps)) {
    await replaceNovelLore(transaction, novel);
  }
}

export async function persistNovelMetadata(novel: Novel, previous?: Novel) {
  if (Platform.OS === 'web') return;
  return runDatabaseWrite(await getAppDatabase(), (tx) => writeNovelMetadataInDatabase(tx, novel, true, previous));
}

export async function persistNovelChapter(novelId: string, chapter: NovelChapter) {
  if (Platform.OS === 'web') return;
  return (async () => {
    const db = await getAppDatabase();
    await runDatabaseWrite(db, async (transaction) => {
      await ensureNovelExists(transaction, novelId);
      await upsertChapter(transaction, chapterRow(novelId, chapter));
    });
  })();
}

/** An explicit save publishes only after the complete chapter batch is durable. */
export async function persistNovelChapterChanges(
  novel: Novel,
  chapters: NovelChapter[],
  changedCanonIds: ReadonlySet<string>,
  deletedChapterIds: readonly string[] = [],
  previous?: Novel,
) {
  if (Platform.OS === 'web') return;
  return (async () => {
    const db = await getAppDatabase();
    await runDatabaseWrite(db, async (transaction) => {
      await ensureNovelExists(transaction, novel.id);
      for (const chapter of chapters) {
        await upsertChapter(transaction, chapterRow(novel.id, chapter));
        if (changedCanonIds.has(chapter.id)) {
          await markMemoriesStaleByChapter(transaction, novel.id, chapter.id, novel.updatedAt);
          await markStoryFactsStaleByChapter(transaction, novel.id, chapter.id, chapter.index, novel.updatedAt);
        }
      }
      for (const chapterId of deletedChapterIds) {
        const old = previous?.chapters?.find((chapter) => chapter.id === chapterId);
        if (old?.status === 'final') {
          await markMemoriesStaleByChapter(transaction, novel.id, chapterId, novel.updatedAt);
          await markStoryFactsStaleByChapter(transaction, novel.id, chapterId, old.index, novel.updatedAt);
        }
        await deleteChapter(transaction, chapterId);
      }
      await writeNovelMetadataInDatabase(transaction, novel, true, previous);
    });
  })();
}

export async function removeNovelChapterFromDatabase(novelId: string, chapterId: string) {
  if (Platform.OS === 'web') return;
  return (async () => {
    const db = await getAppDatabase();
    await runDatabaseWrite(db, (transaction) => deleteChapter(transaction, chapterId));
  })();
}

export async function removeNovelFromDatabase(novelId: string) {
  if (Platform.OS === 'web') return;
  return (async () => {
    const db = await getAppDatabase();
    await runDatabaseWrite(db, (transaction) => deleteNovel(transaction, novelId));
  })();
}
