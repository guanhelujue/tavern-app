import { buildStoryImportPatch,storyImportFingerprint,type StoryImportReport } from '@/features/story-import/model';
import { markNovelChapterStateStale } from '@/store/novel-normalization';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
NovelChapterBackup
} from '@/types/tavern';
import { buildLegacyNovelChapters } from '@/utils/novel-legacy-chapters';
import { buildImportedNovelChapters,validateNovelTextImport } from '@/utils/novel-text-import';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'nowIso' | 'appendNovelOutlineVersion' | 'saveChapterChanges'>;
export function createChaptersActions(context: Context): Pick<TavernActions, 'saveNovelChapter' | 'appendNovelChapters' | 'importNovelText' | 'addNovelChapter' | 'updateNovelChapter' | 'finalizeNovelChapter' | 'deleteNovelChapter' | 'saveNovelChapterAudit' | 'replaceNovelForeshadowings' | 'applyNovelStoryImport' | 'backupNovelChapter' | 'rollbackNovelChapter'> {
  const { get, set, acquireNovelWriteLock, releaseNovelWriteLock, nowIso, appendNovelOutlineVersion, saveChapterChanges } = context;
  return {
saveNovelChapter: (novelId, chapter) => saveChapterChanges(novelId, (novel) => {
        const existing = novel.chapters?.find((item) => item.id === chapter.id);
        if (existing && existing.updatedAt !== chapter.updatedAt) throw new Error('章节已更新，请重新打开后再保存。');
        if (existing && existing.contentStatus && existing.contentStatus !== 'loaded') throw new Error('请等待章节正文加载完成后再保存。');
        if (novel.chapters?.some((item) => item.id !== chapter.id && item.index === chapter.index)) throw new Error('该章号已存在，请重新打开章节目录。');
        return [{ ...chapter, status: 'draft', contentStatus: 'loaded', updatedAt: nowIso() }];
      }),
appendNovelChapters: (novelId, chapters) => saveChapterChanges(novelId, (novel) => {
        const ids = new Set(novel.chapters?.map((chapter) => chapter.id));
        const indexes = new Set(novel.chapters?.map((chapter) => chapter.index));
        for (const chapter of chapters) {
          if (ids.has(chapter.id) || indexes.has(chapter.index)) throw new Error('章节已存在，请重新打开目录后重试。');
          ids.add(chapter.id); indexes.add(chapter.index);
        }
        return chapters.map((chapter) => ({ ...chapter, contentStatus: 'loaded' }));
      }),
importNovelText: (novelId, imported) => saveChapterChanges(novelId, (novel) => {
        const legacy = buildLegacyNovelChapters(novelId, get().novelConversations[novelId] ?? [], novel.chapters ?? []);
        const validation = validateNovelTextImport({ imported, existingChapters: novel.chapters,
          generationJobs: novel.novelGenerationJobs, legacyChapters: legacy });
        if (!validation.ok) throw new Error(validation.reason);
        return buildImportedNovelChapters(imported.chapters, novel.chapters ?? []);
      }),
addNovelChapter: (novelId, chapter) => {
        const affectsCanon = chapter.status === 'final';
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? affectsCanon
                ? markNovelChapterStateStale(
                    { ...novel, chapters: [...(novel.chapters ?? []), chapter], updatedAt: chapter.updatedAt },
                    chapter.index,
                  )
                : { ...novel, chapters: [...(novel.chapters ?? []), chapter], updatedAt: chapter.updatedAt }
              : novel,
          ),
          ...(affectsCanon && state.novelConversationMeta[novelId]
            ? { novelConversationMeta: { ...state.novelConversationMeta, [novelId]: { ...state.novelConversationMeta[novelId], memoryStale: true } } }
            : {}),
        }));
      },
updateNovelChapter: (novelId, chapterId, updates) => {
        const current = get().novels.find((novel) => novel.id === novelId);
        const chapter = current?.chapters?.find((item) => item.id === chapterId);
        const affectsCanon = chapter?.status === 'final';
        const timestamp = new Date().toISOString();
        set((state) => ({
          novels: state.novels.map((novel) => {
            if (novel.id !== novelId) return novel;
            const next = {
              ...novel,
              chapters: (novel.chapters ?? []).map((item) => item.id === chapterId
                ? { ...item, ...updates, status: 'draft' as const, updatedAt: timestamp } : item),
              updatedAt: timestamp,
            };
            return affectsCanon ? markNovelChapterStateStale(next, chapter.index) : next;
          }),
          ...(affectsCanon && state.novelConversationMeta[novelId]
            ? { novelConversationMeta: { ...state.novelConversationMeta, [novelId]: { ...state.novelConversationMeta[novelId], memoryStale: true } } }
            : {}),
        }));
      },
finalizeNovelChapter: async (novelId, chapterId) => {
        const result = await get().confirmNovelChapter(novelId, chapterId);
        if (!result.committed) {
          throw new Error(`章节未定稿：${result.warnings.join('；') || '验收未通过'}`);
        }
      },
deleteNovelChapter: (novelId, chapterId) => {
        const current = get().novels.find((novel) => novel.id === novelId);
        const chapter = current?.chapters?.find((item) => item.id === chapterId);
        const affectsCanon = chapter?.status === 'final';
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? affectsCanon ? markNovelChapterStateStale(
                  { ...novel, chapters: (novel.chapters ?? []).filter((item) => item.id !== chapterId), updatedAt: new Date().toISOString() },
                  chapter?.index ?? 1,
                )
                : { ...novel, chapters: (novel.chapters ?? []).filter((item) => item.id !== chapterId), updatedAt: new Date().toISOString() }
              : novel,
          ),
          ...(affectsCanon && state.novelConversationMeta[novelId]
            ? { novelConversationMeta: { ...state.novelConversationMeta, [novelId]: { ...state.novelConversationMeta[novelId], memoryStale: true } } }
            : {}),
        }));
      },
saveNovelChapterAudit: (novelId, audit) =>
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...novel,
                  audits: [
                    {
                      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                      createdAt: new Date().toISOString(),
                      ...audit,
                    },
                    ...(novel.audits ?? []),
                  ].slice(0, 200),
                  updatedAt: new Date().toISOString(),
                }
              : novel,
          ),
        })),
replaceNovelForeshadowings: (novelId, items) =>
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? { ...novel, foreshadowings: items, updatedAt: new Date().toISOString() }
              : novel,
          ),
        })),
applyNovelStoryImport: (novelId, candidate, selectedIds, baseFingerprint) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'story-import');
        if (!lockOwner) throw new Error('作品正在更新状态，请稍后再写入。');
        let report: StoryImportReport = { appliedCount: 0, skipped: [], kinds: [] };
        try {
          const state = get();
            const novel = state.novels.find((item) => item.id === novelId);
            if (!novel) throw new Error('作品已不存在。');
            if (novel.novelGenerationJobs?.some((job) => job.status === 'running')) throw new Error('请等待当前写作任务结束后再写入资料。');
            if (storyImportFingerprint(novel) !== baseFingerprint) throw new Error('作品资料已发生变化，请刷新对照后重新选择。');
            const result = buildStoryImportPatch(novel, candidate, selectedIds);
            if (!result.appliedCount) throw new Error('没有可写入的所选内容，请重新检查选择。');
            report = { appliedCount: result.appliedCount, skipped: result.skipped, kinds: result.kinds, firstLoreCollectionId: result.firstLoreCollectionId };
            let updated = { ...novel, ...result.patch, updatedAt: nowIso() };
            if (result.patch.outline) {
              if (novel.outline) updated = appendNovelOutlineVersion(updated, 'novel', novel.outline, 'manual', '导入资料前的大纲');
              updated = appendNovelOutlineVersion(updated, 'novel', result.patch.outline, 'manual', '采用导入资料');
            }
          set({ novels: state.novels.map((item) => item.id === novelId ? updated : item) });
          return report;
        } finally {
          releaseNovelWriteLock(novelId, lockOwner);
        }
      },
backupNovelChapter: (novelId, chapterId) =>
        set((state) => ({
          novels: state.novels.map((novel) => {
            if (novel.id !== novelId) {
              return novel;
            }

            const chapter = (novel.chapters ?? []).find((item) => item.id === chapterId);
            if (!chapter) {
              return novel;
            }

            const backup: NovelChapterBackup = {
              id: `backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              chapterId,
              title: chapter.title,
              content: chapter.content,
              summary: chapter.summary,
              goal: chapter.goal,
              createdAt: new Date().toISOString(),
            };

            return {
              ...novel,
              chapterBackups: [...(novel.chapterBackups ?? []), backup].slice(-50),
              updatedAt: new Date().toISOString(),
            };
          }),
        })),
rollbackNovelChapter: async (novelId, chapterId, backupId) => {
        const novel = get().novels.find((item) => item.id === novelId);
        const backup = novel?.chapterBackups?.find(
          (item) => item.id === backupId && item.chapterId === chapterId,
        );
        if (!backup || !novel?.chapters?.some((item) => item.id === chapterId)) return;
        // Use the same draft, invalidation and database path as a manual edit.
        await get().saveNovelChapter(novelId, {
          ...novel.chapters!.find((item) => item.id === chapterId)!,
          title: backup.title,
          content: backup.content,
          ...(typeof backup.summary === 'string' ? { summary: backup.summary } : {}),
          ...(typeof backup.goal === 'string' ? { goal: backup.goal } : {}),
        });
      }
  };
}
