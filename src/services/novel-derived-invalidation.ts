import { runDatabaseWrite } from '@/db/transaction';
import { getAppDatabase } from '@/db/database';
import { Platform } from 'react-native';
import { markMemoriesStaleByChapter } from '@/db/repositories/memories';
import { markStoryFactsStaleByChapter } from '@/db/repositories/story-facts';
import { invalidateStoryAnalysis } from '@/services/novel-story-state';
import type { Novel, NovelStoryAnalysis } from '@/types/tavern';
import { getStoryLoreSource } from '@/utils/novel-lore';

function markCollectionStale<T extends { stale?: boolean; stateVersion?: number }>(
  items: T[] | undefined,
  stateVersion: number,
) {
  return (items ?? []).map((item) => ({ ...item, stale: true, stateVersion }));
}

function invalidateFromChapter<T extends { locked?: boolean }>(item: T, chapter: number | undefined, fromChapter: number, stateVersion: number): T {
  return !item.locked && chapter !== undefined && chapter > 0 && chapter >= fromChapter ? { ...item, stale: true, stateVersion } : item;
}

/** Pure invalidation for the in-memory compatibility projection. */
export function invalidateNovelDerivedState(
  novel: Novel,
  analysis: NovelStoryAnalysis | null,
  fromChapterIndex: number,
) {
  const stateVersion = Math.max(1, (analysis?.stateVersion ?? 0) + 1);
  const nextNovel: Novel = {
    ...novel,
    characterDossiers: markCollectionStale(novel.characterDossiers, stateVersion),
    loreEntries: (novel.loreEntries ?? []).map(entry => invalidateFromChapter(entry, getStoryLoreSource(entry)?.chapter, fromChapterIndex, stateVersion)),
    relationGraphs: (novel.relationGraphs ?? []).map((graph) => ({
      ...graph,
      stale: true,
      stateVersion,
      nodes: markCollectionStale(graph.nodes, stateVersion),
      edges: markCollectionStale(graph.edges, stateVersion),
    })),
    novelStoryAnalysis: undefined,
    novelForecasts: (novel.novelForecasts ?? []).map((item) => ({ ...item, status: 'stale' as const })),
    novelContinuationPlans: (novel.novelContinuationPlans ?? []).map((item) => ({ ...item, status: 'stale' as const })),
    novelBranches: (novel.novelBranches ?? []).map((item) => ({ ...item, status: 'stale' as const })),
  };
  const nextAnalysis = invalidateStoryAnalysis(analysis, fromChapterIndex);
  if (nextAnalysis) {
    nextAnalysis.stateVersion = stateVersion;
    nextAnalysis.worldFacts = nextAnalysis.worldFacts.map(fact => invalidateFromChapter(fact, fact.sourceChapter, fromChapterIndex, stateVersion));
    nextAnalysis.characters = markCollectionStale(nextAnalysis.characters, stateVersion);
    nextAnalysis.characterStates = markCollectionStale(nextAnalysis.characterStates, stateVersion);
    nextAnalysis.relationships = markCollectionStale(nextAnalysis.relationships, stateVersion);
    nextAnalysis.timeline = markCollectionStale(nextAnalysis.timeline, stateVersion);
    nextAnalysis.plotThreads = markCollectionStale(nextAnalysis.plotThreads, stateVersion);
    nextAnalysis.hooks = markCollectionStale(nextAnalysis.hooks, stateVersion);
    nextAnalysis.chapterSummaries = markCollectionStale(nextAnalysis.chapterSummaries, stateVersion);
  }
  return {
    novel: nextAnalysis ? { ...nextNovel, novelStoryAnalysis: nextAnalysis } : nextNovel,
    analysis: nextAnalysis,
    stateVersion,
  };
}

/** Persist invalidation markers so a rebuild can be resumed after a crash. */
export async function invalidateNovelDerivedStateInDatabase(
  novelId: string,
  chapterId: string,
  chapterIndex: number,
) {
  if (Platform.OS === 'web') return;
  const db = await getAppDatabase();
  const now = new Date().toISOString();
  await runDatabaseWrite(db, async (tx) => {
    await markMemoriesStaleByChapter(tx, novelId, chapterId, now);
    await markStoryFactsStaleByChapter(tx, novelId, chapterId, chapterIndex, now);
  });
}
