import { getAppDatabase } from '@/db/database';
import {
persistNovelChapterChanges
} from '@/db/novel-write-repository';
import { loadLatestChapterMission } from '@/db/repositories/chapter-missions';
import { listActiveStoryFacts } from '@/db/repositories/story-facts';
import { resolveApiSettings } from '@/store/novel-normalization';
import { resolveNovelAuditBoundaries } from '@/services/novel-audit-boundaries';
import {
getNovelAuditSourceFingerprint,
isNovelRewriteAuditCurrent,
} from '@/services/novel-audit-freshness';
import {
commitNovelChapter,
fingerprintChapterContent,
recordBlockedMissionVerification,
} from '@/services/novel-canon-commit';
import { verifyChapterMission } from '@/services/novel-chapter-mission';
import {
auditChapterWithRules,
factCheckChapter,
getFinalChapters,
syncForeshadowings
} from '@/services/novel-continuation-pipeline';
import { processProjectionRebuildJobs } from '@/services/novel-projection-rebuild-worker';
import {
applyChapterToStoryState,
auditRewriteChapter,
extractChapterStateDelta,
reviseRewriteChapter,
shouldAdoptRevision
} from '@/services/novel-rewrite-pipeline';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
Novel,
NovelAuditIssue,
NovelChapter,
NovelMissionVerification,
NovelRewriteAudit,
NovelStoryAnalysis,
NovelStorySnapshot
} from '@/types/tavern';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import { Platform } from 'react-native';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'buildStoreCompletion' | 'nowIso' | 'makeId' | 'filingScope' | 'saveAnalyzedCharacterScope' | 'saveChapterChanges' | 'publishDurablePatch' | 'assertSessionStorageReady'>;
export function createReviewActions(context: Context): Pick<TavernActions, 'auditNovelChapter' | 'auditRewriteChapter' | 'reviseNovelChapter' | 'confirmNovelChapter' | 'confirmBranchChapter'> {
  const { get, set, saveChapterChanges, acquireNovelWriteLock, releaseNovelWriteLock, buildStoreCompletion, nowIso, makeId, filingScope, saveAnalyzedCharacterScope, publishDurablePatch, assertSessionStorageReady } = context;
  return {
auditNovelChapter: async (novelId, chapterId) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'auditNovelChapter');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        let novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }

        const chapter = (novel.chapters ?? []).find((item) => item.id === chapterId);

        if (!chapter) {
          throw new Error('章节不存在。');
        }

        const issues: NovelAuditIssue[] = auditChapterWithRules(chapter);
        const sourceFingerprint = getNovelAuditSourceFingerprint(novel, chapter);

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'review',
        });
        const recentChapters = getFinalChapters(novel)
          .filter((item) => item.index < chapter.index)
          .slice(-3);

        let modelId: string | undefined;
        let factTokens = 0;
        let reportedHooks: Awaited<ReturnType<typeof factCheckChapter>>['foreshadowings'] = [];

        try {
          const fc = await factCheckChapter({ apiSettings, novel, chapter, recentChapters, signal: lockOwner.signal });
          issues.push(...fc.issues);
          modelId = fc.modelId;
          factTokens = fc.tokens;
          reportedHooks = fc.foreshadowings;
        } catch (error) {
          if (lockOwner.signal.aborted) throw error;
          // Utility lane down — keep rule-only results.
        }

        const latestNovel = get().novels.find((item) => item.id === novelId);
        const latestChapter = latestNovel?.chapters?.find((item) => item.id === chapterId);
        const stale = !latestNovel || !latestChapter || getNovelAuditSourceFingerprint(latestNovel, latestChapter) !== sourceFingerprint;
        get().saveNovelChapterAudit(novelId, {
          chapterId,
          chapterIndex: chapter.index,
          issues,
          passed: issues.length === 0,
          modelId,
          sourceFingerprint,
          stale,
        });
        get()
          .recordNovelContinuationUsage(novelId, 'fact-check', factTokens);

        if (!stale && chapter.status === 'final' && latestChapter.status === 'final' && latestNovel.continuationSettings?.autoForeshadowingTrack !== false && reportedHooks.length > 0) {
          const merged = syncForeshadowings(
            latestNovel.foreshadowings ?? [],
            reportedHooks,
            chapter.index,
          );
          get().replaceNovelForeshadowings(novelId, merged);
        }
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
auditRewriteChapter: async (novelId, chapterId) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'auditRewriteChapter');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }
        const chapter = (novel.chapters ?? []).find((item) => item.id === chapterId);
        if (!chapter) {
          throw new Error('章节不存在。');
        }
        const sourceFingerprint = getNovelAuditSourceFingerprint(novel, chapter);

        const plan = (novel.novelContinuationPlans ?? [])[0] ?? null;
        const forecast = plan
          ? (novel.novelForecasts ?? []).find((item) => item.forecastId === plan.forecastId) ?? null
          : null;

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'review',
        });
        const completion = buildStoreCompletion(apiSettings, undefined, lockOwner.signal);
        const result = await auditRewriteChapter({
          novelName: novel.name,
          novelSystemPrompt: novel.systemPrompt,
          chapter,
          characterContext: buildNovelCharacterContext(novel, `第${chapter.index}章\n${chapter.goal}`, chapter.content, undefined, { chapterIndex: chapter.index }),
          analysis: novel.novelStoryAnalysis ?? null,
          plan,
          forecast,
          recentChapters: getFinalChapters(novel),
          userGuide: forecast?.userGuide ?? {
            endingPreference: '',
            targetLength: '',
            mustKeep: '',
            mustAvoid: '',
          },
          completion,
        });

        const audit: NovelRewriteAudit = {
          auditId: makeId('rewrite-audit'),
          chapterId,
          chapterIndex: chapter.index,
          issues: result.issues,
          score: result.score,
          passed: result.passed,
          createdAt: nowIso(),
          modelId: result.modelId,
          sourceFingerprint,
          stale: (() => {
            const latestNovel = get().novels.find((item) => item.id === novelId);
            const latestChapter = latestNovel?.chapters?.find((item) => item.id === chapterId);
            return !latestNovel || !latestChapter ||
              getNovelAuditSourceFingerprint(latestNovel, latestChapter) !== sourceFingerprint;
          })(),
        };

        get()
          .recordNovelContinuationUsage(novelId, 'rewrite-audit', result.tokens);

        set((s) => ({
          novels: s.novels.map((item) =>
            item.id === novelId
              ? {
                  ...item,
                  novelRewriteAudits: [audit, ...(item.novelRewriteAudits ?? [])].slice(0, 100),
                  updatedAt: nowIso(),
                }
              : item,
          ),
        }));
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
reviseNovelChapter: async (novelId, chapterId, options) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'reviseNovelChapter');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }
        const chapter = (novel.chapters ?? []).find((item) => item.id === chapterId);
        if (!chapter || chapter.status !== 'draft') {
          throw new Error('只有草稿章节可以修订。');
        }
        const audit = (novel.novelRewriteAudits ?? []).find((item) =>
          isNovelRewriteAuditCurrent(item, chapterId, getNovelAuditSourceFingerprint(novel, chapter)),
        );
        if (!audit) {
          throw new Error('请先审查本章，再使用 AI 修订。');
        }

        const plan = (novel.novelContinuationPlans ?? [])[0] ?? null;
        const forecast = plan
          ? (novel.novelForecasts ?? []).find((item) => item.forecastId === plan.forecastId) ?? null
          : null;

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'review',
        });
        const completion = buildStoreCompletion(apiSettings, undefined, lockOwner.signal);

        // 1) 修订（仅 local 问题；结构性默认跳过）。
        const revised = await reviseRewriteChapter({
          novelName: novel.name,
          novelSystemPrompt: novel.systemPrompt,
          chapter,
          audit,
          completion,
          allowStructural: options?.allowStructural,
        });

        // 2) 修订后重新审查，避免“修一个问题引入新问题”。
        const reAudit = await auditRewriteChapter({
          novelName: novel.name,
          novelSystemPrompt: novel.systemPrompt,
          chapter: { ...chapter, content: revised.content },
          characterContext: buildNovelCharacterContext(novel, `第${chapter.index}章\n${chapter.goal}`, revised.content, undefined, { chapterIndex: chapter.index }),
          analysis: novel.novelStoryAnalysis ?? null,
          plan,
          forecast,
          recentChapters: getFinalChapters(novel),
          userGuide: forecast?.userGuide ?? {
            endingPreference: '',
            targetLength: '',
            mustKeep: '',
            mustAvoid: '',
          },
          completion,
        });

        // 3) 保留更好版本：修订版明确更优才采用，否则保留原稿。
        const adopted = shouldAdoptRevision({
          originalScore: audit.score,
          revisedScore: reAudit.score,
          originalPassed: audit.passed,
          revisedPassed: reAudit.passed,
        });
        const timestamp = nowIso();

        get()
          .recordNovelContinuationUsage(novelId, 'rewrite-revise', revised.tokens + reAudit.tokens);
        const latestNovel = get().novels.find((item) => item.id === novelId);
        const latestChapter = latestNovel?.chapters?.find((item) => item.id === chapterId);
        if (!latestChapter || (['updatedAt', 'status', 'title', 'content', 'summary', 'goal'] as const)
          .some((key) => latestChapter[key] !== chapter[key])) {
          throw new Error('修订期间章节已被修改或删除，本次结果未覆盖你的内容。请重新审查后再修订。');
        }
        if (!latestNovel || getNovelAuditSourceFingerprint(latestNovel, latestChapter) !== getNovelAuditSourceFingerprint(novel, chapter)) {
          throw new Error('修订期间作品设定或前文已变化，本次结果未覆盖原稿，请重新审查后再修订。');
        }
        if (!adopted) return { adopted: false, score: reAudit.score };

        get().backupNovelChapter(novelId, chapterId);
        await saveChapterChanges(novelId, () => [{ ...latestChapter, content: revised.content }], true);
        const newAudit: NovelRewriteAudit = {
          auditId: makeId('rewrite-audit'),
          chapterId,
          chapterIndex: chapter.index,
          issues: reAudit.issues,
          score: reAudit.score,
          passed: reAudit.passed,
          createdAt: timestamp,
          modelId: reAudit.modelId,
          sourceFingerprint: getNovelAuditSourceFingerprint(
            get().novels.find((item) => item.id === novelId) ?? novel,
            { ...chapter, content: revised.content },
          ),
          stale: false,
        };

        set((s) => ({
          novels: s.novels.map((item) =>
            item.id === novelId
              ? {
                  ...item,
                  novelRewriteAudits: [newAudit, ...(item.novelRewriteAudits ?? [])].slice(0, 100),
                  updatedAt: timestamp,
                }
              : item,
          ),
        }));

        return { adopted, score: reAudit.score };
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
confirmNovelChapter: async (novelId, chapterId, options) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'confirm');
        if (!lockOwner) throw new Error('该小说正在执行其他状态任务，请稍后再试。');
        try {
          await get().hydrateNovelChapterContent(chapterId);
          const state = get();
          const novel = state.novels.find((item) => item.id === novelId);
          if (!novel) throw new Error('小说不存在。');
          const chapter = novel.chapters?.find((item) => item.id === chapterId);
          if (!chapter || chapter.status !== 'draft') throw new Error('草稿章节不存在或已确认。');
          if (chapter.contentStatus && chapter.contentStatus !== 'loaded') throw new Error('请等待本章正文加载完成后再定稿。');
          if (!chapter.content.trim()) throw new Error('空白章节不能定稿。');
          const characterScope = filingScope(novel);
          const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { purpose: 'utility', task: 'analysis' });
          const completion = buildStoreCompletion(apiSettings, undefined, lockOwner.signal);
          const analysis = characterScope.owner.novelStoryAnalysis ?? {
            stateVersion: 0,
            lastAnalyzedChapter: 0,
            manifest: {
              schemaVersion: 1,
              status: 'idle',
              progress: 0,
              totalChapters: getFinalChapters(novel).length,
              updatedAt: nowIso(),
            },
            worldFacts: [],
            characters: [],
            characterStates: [],
            relationships: [],
            timeline: [],
            plotThreads: [],
            hooks: [],
            chapterSummaries: [],
            styleProfile: {
              pointOfView: '',
              sentenceLength: '',
              dialogueRatio: '',
              pacing: '',
              languageFeatures: '',
            },
            checkpoint: undefined,
          };

          // 1) 从最终正文提取状态增量（LLM + strict 校验）。失败则正文保留草稿，不继续。
          const delta = await extractChapterStateDelta({
            novelName: novel.name,
            chapter,
            analysis,
            completion,
          });
          let missionVerification: NovelMissionVerification | undefined;
          if (Platform.OS !== 'web') {
            const missionDb = await getAppDatabase();
            const storedMission = await loadLatestChapterMission(missionDb, novelId, chapter.index);
            if (storedMission) {
              try {
                missionVerification = verifyChapterMission({
                  mission: JSON.parse(storedMission.missionJson),
                  redLines: JSON.parse(storedMission.redLinesJson),
                  content: chapter.content,
                  delta,
                  now: nowIso(),
                });
              } catch {
                missionVerification = undefined;
              }
            }
          }

          // 硬门禁：任务验收未通过且非 override 时，不写正式稿，保留草稿并落审计问题。
          if (missionVerification && !missionVerification.passed && !options?.override) {
            await recordBlockedMissionVerification({
              novelId,
              chapterId,
              canonRevision: novel.canonRevision ?? 0,
              verification: missionVerification,
              createdAt: nowIso(),
            });
            return { committed: false, warnings: missionVerification.warnings };
          }

          // The extraction ran asynchronously. Re-read the draft before
          // committing so an edit, deletion, or competing state update cannot
          // publish an analysis calculated from stale prose.
          const latestBeforeCommit = get().novels.find((item) => item.id === novelId);
          const latestChapter = latestBeforeCommit?.chapters?.find((item) => item.id === chapterId);
          if (
            !latestBeforeCommit ||
            !latestChapter ||
            latestChapter.status !== 'draft' ||
            latestChapter.updatedAt !== chapter.updatedAt ||
            latestChapter.content !== chapter.content ||
            (latestBeforeCommit.novelStoryAnalysis?.stateVersion ?? 0) !== (novel.novelStoryAnalysis?.stateVersion ?? 0) ||
            (latestBeforeCommit.canonRevision ?? 0) !== (novel.canonRevision ?? 0)
          ) {
            throw new Error('章节在定稿期间发生变化，请重新打开并重试。');
          }

          // 2) 更新 StoryState：stateVersion+1。
          const nextAnalysis = applyChapterToStoryState({ analysis, chapter, delta });
          const timestamp = nowIso();
          const snapshotLabel = options?.snapshotLabel ?? `确认第${chapter.index}章`;
          const chapters = (latestBeforeCommit.chapters ?? []).map((item) =>
            item.id === chapterId
              ? { ...item, status: 'final' as const, updatedAt: timestamp }
              : item,
          );
          const snapshot: NovelStorySnapshot = {
            snapshotId: makeId('snapshot'),
            label: snapshotLabel,
            stateVersion: nextAnalysis.stateVersion,
            chapters,
            analysis: nextAnalysis,
            createdAt: timestamp,
          };

          let canonRevision = novel.canonRevision ?? 0;
          let needsProjectionRebuild = false;
          const auditBoundaries = resolveNovelAuditBoundaries(chapter.index, novel.outline);
          if (Platform.OS !== 'web') {
            const contentHash = fingerprintChapterContent(chapter.title, chapter.content);
            const commit = await commitNovelChapter({
              novel,
              chapter,
              nextAnalysis,
              delta,
              snapshot,
              idempotencyKey: `${chapter.id}:confirm:${chapter.updatedAt}:${contentHash}`,
              expectedChapterUpdatedAt: chapter.updatedAt,
              createdAt: timestamp,
              missionVerification,
              auditBoundaries,
            });
            canonRevision = commit.canonRevision;
            needsProjectionRebuild = commit.needsProjectionRebuild;
          }
          const committedAnalysis: NovelStoryAnalysis = {
            ...nextAnalysis,
            ...(Platform.OS === 'web' ? {} : { canonRevision }),
          };
          const committedSnapshot: NovelStorySnapshot = {
            ...snapshot,
            ...(Platform.OS === 'web' ? {} : { canonRevision }),
            analysis: committedAnalysis,
          };

          // 3) Native SQLite has committed canon atomically. Zustand is now only
          // the UI projection; Web keeps the compatibility in-memory path.
          set((s) => {
            const target = s.novels.find((item) => item.id === novelId);
            if (!target) {
              return s;
            }
            return {
              novels: s.novels.map((item) =>
                item.id === novelId
                  ? saveAnalyzedCharacterScope({
                      ...item,
                      chapters: item.chapters?.map((entry) =>
                        entry.id === chapterId && entry.status === 'draft' && entry.updatedAt === chapter.updatedAt && entry.content === chapter.content
                          ? { ...entry, status: 'final', updatedAt: timestamp }
                          : entry),
                      canonRevision,
                      novelStorySnapshots: [committedSnapshot, ...(item.novelStorySnapshots ?? [])].slice(0, 20),
                      updatedAt: timestamp,
                    }, committedAnalysis, characterScope.worldId, true)
                  : item,
              ),
            };
          });
          if (needsProjectionRebuild) {
            void processProjectionRebuildJobs()
              .then(async () => {
                const projectionDb = await getAppDatabase();
                const facts = await listActiveStoryFacts(projectionDb, novelId, { limit: 1000 });
                set((state) => ({
                  novels: state.novels.map((item) => item.id === novelId ? {
                    ...item,
                    novelStoryFacts: facts.map((fact) => ({
                      id: fact.id,
                      factType: fact.factType,
                      subjectId: fact.subjectId,
                      contentJson: fact.contentJson,
                      sourceEventId: fact.sourceEventId,
                      stateVersion: fact.stateVersion,
                      confidence: fact.confidence,
                      locked: fact.locked === 1,
                      stale: fact.stale === 1,
                    })),
                  } : item),
                }));
              })
              .catch((error) => {
                console.error('[novel] shadow projection rebuild failed', error);
              });
          }
          return { committed: true, warnings: [] };
        } finally {
          releaseNovelWriteLock(novelId, lockOwner);
        }
      },
confirmBranchChapter: async (novelId, branchId, chapterId) => {
        assertSessionStorageReady();
        const lockOwner = acquireNovelWriteLock(novelId, 'confirm-branch');
        if (!lockOwner) {
          throw new Error('该小说正在执行其他状态任务，请稍后再试。');
        }

        try {
          await get().hydrateNovelChapterContent(chapterId);
          const novel = get().novels.find((item) => item.id === novelId);
          const branch = novel?.novelBranches?.find((item) => item.branchId === branchId);
          const chapter = novel?.chapters?.find((item) => item.id === chapterId);
          if (!novel || !branch || !chapter || chapter.status !== 'draft') throw new Error('草稿章节或分支不存在，或章节已确认。');
          if (chapter.contentStatus && chapter.contentStatus !== 'loaded') throw new Error('请等待本章正文加载完成后再定稿。');
          if (!chapter.content.trim()) throw new Error('空白章节不能定稿。');
          const timestamp = nowIso();
          const finalChapter: NovelChapter = { ...(chapter as NovelChapter), status: 'final', updatedAt: timestamp };
          const applyChanges = (current: Novel): Novel => ({
            ...current,
            chapters: (current.chapters ?? []).filter((item) => item.id !== chapterId),
            novelBranches: (current.novelBranches ?? []).map((branchItem) =>
              branchItem.branchId === branchId
                ? { ...branchItem, chapters: [...branchItem.chapters, finalChapter], updatedAt: timestamp }
                : branchItem,
            ),
            updatedAt: timestamp,
          });
          const updatedNovel = applyChanges(novel);
          await persistNovelChapterChanges(updatedNovel, [], new Set(), [chapterId], novel);
          await publishDurablePatch({
            novels: get().novels.map((item) => item.id === novelId ? applyChanges(item) : item),
          }, applyChanges);
        } finally {
          releaseNovelWriteLock(novelId, lockOwner);
        }
      }
  };
}
