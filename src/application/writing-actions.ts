import { getAppDatabase } from '@/db/database';
import {
persistNovelChapter
} from '@/db/novel-write-repository';
import { listActiveStoryFacts } from '@/db/repositories/story-facts';
import { resolveApiSettings } from '@/store/novel-normalization';
import { isTruncationFinishReason } from '@/services/llm';
import { appendChapterDraft } from '@/services/novel-chapter-drafting';
import { validateNovelChatResponse } from '@/services/novel-chat-response';
import {
getFinalChapters,
resolveContinuationSettings
} from '@/services/novel-continuation-pipeline';
import { abortNovelOperations } from '@/services/novel-coordinator';
import {
isNovelMutationActive
} from '@/services/novel-request-lifecycle';
import {
buildRewriteContext
} from '@/services/novel-rewrite-pipeline';
import {
appendNovelStreamDelta,
beginNovelStream,
clearNovelStream,
} from '@/services/novel-stream-buffer';
import { fitWritingHistory,opensWithSceneBreak,selectChapterContinuity } from '@/services/novel-writing-budget';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
NovelChapter,
NovelGenerationJob
} from '@/types/tavern';
import { countChapterWords,resolveChapterTargetWords } from '@/utils/novel-chapter-length';
import { buildChapterInstruction,normalizeChapterPlanning } from '@/utils/novel-chapter-planning';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import { getOutlineChapters } from '@/utils/novel-outline-structure';
import { buildWritingPromptExtensionBlocks } from '@/utils/writing-prompt-extensions';
import { Platform } from 'react-native';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'buildStoreCompletion' | 'nowIso' | 'makeId'>;
export function createWritingActions(context: Context): Pick<TavernActions, 'recordNovelContinuationUsage' | 'rewriteNovelNextChapter' | 'undoNovelChapterLastRound' | 'resumeNovelGenerationJob' | 'abandonNovelGenerationJob' | 'retryNovelGenerationJob' | 'upsertNovelGenerationJob'> {
  const { get, set, acquireNovelWriteLock, releaseNovelWriteLock, buildStoreCompletion, nowIso, makeId } = context;
  return {
recordNovelContinuationUsage: (novelId, task, tokens) =>
        set((state) => ({
          novels: state.novels.map((novel) => {
            if (novel.id !== novelId) {
              return novel;
            }

            const current = novel.continuationStats?.[task] ?? { calls: 0, tokens: 0 };

            return {
              ...novel,
              continuationStats: {
                ...(novel.continuationStats ?? {}),
                [task]: { calls: current.calls + 1, tokens: current.tokens + tokens },
              },
              updatedAt: new Date().toISOString(),
            };
          }),
        })),
rewriteNovelNextChapter: async (novelId, options) => {
        if (isNovelMutationActive(novelId)) throw new Error('当前作品正在保存，请稍后再生成。');
        const lockOwner = acquireNovelWriteLock(novelId, 'writing-round');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再生成。');
        try {
          const state = get();
          let novel = state.novels.find((item) => item.id === novelId);
          if (!novel) throw new Error('小说不存在。');
          const settings = resolveContinuationSettings(novel);
          const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'writing' });
          if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) throw new Error('当前模型未配置 API Key，请先在设置中完善模型配置。');
          const resumeJob = options?.resumeJobId
            ? novel.novelGenerationJobs?.find((item) => item.jobId === options.resumeJobId)
            : undefined;
          if (options?.resumeJobId && (!resumeJob || resumeJob.kind !== 'write')) throw new Error('只能恢复当前章节的写作任务。');
          const effectiveBranchId = options?.branchId ?? resumeJob?.branchId;
          const branch = effectiveBranchId ? novel.novelBranches?.find((item) => item.branchId === effectiveBranchId) : undefined;
          if (effectiveBranchId && !branch) throw new Error('写作分支不存在。');
          const finalChapters = getFinalChapters(novel);
          const baseChapters = branch
            ? [...finalChapters.filter((chapter) => chapter.index <= branch.divergenceChapter), ...(branch.chapters ?? [])]
            : finalChapters;
          const pendingDraft = !branch ? novel.chapters?.find((item) => item.status === 'draft') : undefined;
          const nextIndex = options?.targetChapterIndex ?? resumeJob?.chapterIndex ?? pendingDraft?.index ?? ((baseChapters.at(-1)?.index ?? 0) + 1);
          if (!Number.isInteger(nextIndex) || nextIndex < 1) throw new Error('章节编号必须为正整数。');
          if (novel.chapters?.some((item) => item.status === 'final' && item.index === nextIndex)) throw new Error(`第${nextIndex}章已经定稿，不能重复写入。`);
          let existingDraft = novel.chapters?.find((item) => item.status === 'draft' && item.index === nextIndex);
          if (resumeJob?.chapterId && existingDraft?.id !== resumeJob.chapterId) throw new Error('原草稿已不存在，不能恢复旧任务。');
          if (existingDraft) await get().hydrateNovelChapterContent(existingDraft.id);
          novel = get().novels.find((item) => item.id === novelId)!;
          existingDraft = novel.chapters?.find((item) => item.id === existingDraft?.id);
          if (existingDraft?.contentStatus && existingDraft.contentStatus !== 'loaded') throw new Error('本章正文尚未加载完成，请加载后再续写。');
          const existingContent = existingDraft?.content ?? '';
          const continuingDraft = Boolean(existingContent.trim());
          const planning = normalizeChapterPlanning(options?.planning ?? existingDraft?.planning ?? resumeJob?.chapterPlanning);
          const outlineChapters = getOutlineChapters(novel.outline);
          const recentChapters: NovelChapter[] = [];
          if (!continuingDraft) {
            const byIndex = new Map(baseChapters.filter((chapter) => chapter.status === 'final').map((chapter) => [chapter.index, chapter]));
            const sceneEnds = new Set(outlineChapters.filter((chapter) => chapter.sceneEnd).map((chapter) => chapter.index));
            let remaining = settings.recentProseChars ?? 15000;
            let followingScene = planning.scene.trim();
            for (let index = nextIndex - 1; index >= 1 && remaining > 0; index--) {
              const chapter = byIndex.get(index);
              if (!chapter) break;
              const scene = chapter.planning?.scene?.trim() ?? '';
              const isPreviousChapter = index === nextIndex - 1;
              const differentScene = Boolean(scene && followingScene && scene !== followingScene);
              const sceneEndsHere = sceneEnds.has(index) || differentScene;
              // Beyond the previous chapter, require a continuous, explicitly identified scene.
              if (!isPreviousChapter && (sceneEndsHere || !scene || scene !== followingScene)) break;
              const branchChapter = branch?.chapters.find((item) => item.id === chapter.id);
              if (!branchChapter) await get().hydrateNovelChapterContent(chapter.id);
              const hydrated = branchChapter ?? get().novels.find((item) => item.id === novelId)?.chapters?.find((item) => item.id === chapter.id);
              if (hydrated?.contentStatus && hydrated.contentStatus !== 'loaded') throw new Error(`请等待第${index}章正文加载完成后再写作。`);
              if (!hydrated) break;
              const passage = selectChapterContinuity(hydrated, remaining, sceneEndsHere);
              if (!passage) break;
              recentChapters.unshift(passage);
              if (sceneEndsHere || passage.content.trim() !== hydrated.content.trim() || opensWithSceneBreak(hydrated.content)) break;
              remaining -= passage.content.length;
              followingScene = scene;
            }
          }
          novel = get().novels.find((item) => item.id === novelId)!;
          const lastChapter = recentChapters.at(-1) ?? null;
          const rawInstruction = options?.userInstruction?.trim() ?? resumeJob?.userInstruction ?? '';
          const instruction = buildChapterInstruction(rawInstruction, planning);
          const outlineChapter = outlineChapters.find((item) => item.index === nextIndex);
          const outlineGoal = outlineChapter?.goal?.trim() ?? '';
          const retrievalQuery = [...new Set([instruction, existingDraft?.goal, outlineGoal, outlineChapter?.title, outlineChapter?.endingHook, outlineChapter?.foreshadowing])].filter(Boolean).join('\n');
          const finishChapter = options?.finishChapter ?? resumeJob?.finishChapter ?? false;
          const requestedTargetWords = options?.targetWords ?? resumeJob?.targetWords;
          const targetWords = resolveChapterTargetWords(requestedTargetWords === 0 ? undefined : requestedTargetWords, rawInstruction, settings.targetWords);
          const effectivePlanId = options?.planId ?? resumeJob?.planId;
          const plan = effectivePlanId ? novel.novelContinuationPlans?.find((item) => item.planId === effectivePlanId) ?? null : null;
          const forecast = plan ? novel.novelForecasts?.find((item) => item.forecastId === plan.forecastId) ?? null : null;
          const userGuide = options?.userGuide ?? { endingPreference: '', targetLength: '', mustKeep: '', mustAvoid: '' };
          let storyFacts = continuingDraft ? [] : novel.novelStoryFacts ?? [];
          if (!continuingDraft && Platform.OS !== 'web') {
            const db = await getAppDatabase();
            storyFacts = (await listActiveStoryFacts(db, novelId, { limit: 1000 })).map((fact) => ({
              id: fact.id, factType: fact.factType, subjectId: fact.subjectId,
              contentJson: fact.contentJson, sourceEventId: fact.sourceEventId, stateVersion: fact.stateVersion,
              confidence: fact.confidence, locked: fact.locked === 1, stale: fact.stale === 1,
            }));
          }
          const writingNovel = novel;
          const eventEvidence = options?.eventEvidence?.filter((evidence) => baseChapters.some((chapter) =>
            chapter.status === 'final' && chapter.id === evidence.sourceChapterId && chapter.index === evidence.sourceChapterIndex));
          const retrievalPassage = continuingDraft && existingDraft
            ? selectChapterContinuity(existingDraft, 1200)?.content
            : lastChapter?.content;
          let loreSelection: NonNullable<NovelGenerationJob['loreSelection']> = [];
          const characterContext = buildNovelCharacterContext(novel, retrievalQuery, retrievalPassage, undefined, {
            continuation: continuingDraft, continuationQuery: rawInstruction, chapterIndex: nextIndex,
            onLoreSelection: records => { loreSelection = records; },
          });
          const compose = (prior: NovelChapter[]) => {
            const context = buildRewriteContext({
              novelName: writingNovel.name, novelSystemPrompt: writingNovel.systemPrompt, chapterIndex: nextIndex,
              characterContext,
              currentDraftContent: existingContent, finishChapter,
              eventEvidence,
              analysis: continuingDraft ? null : writingNovel.novelStoryAnalysis ?? null, storyFacts,
              authoredHookKeywords: writingNovel.foreshadowings?.map((hook) => hook.keyword),
              plan, forecast, lastChapter: prior.at(-1) ?? null, recentChapters: prior, userGuide, targetWords,
              writingDirectives: [
                continuingDraft && writingNovel.writingStyle?.trim() ? `【作者指定写作风格】\n${writingNovel.writingStyle.trim()}` : '',
                ...buildWritingPromptExtensionBlocks(state.contentStyleSettings),
              ].filter(Boolean).join('\n\n'),
              maxContextChars: settings.recentProseChars ?? 15000, apiSettings, retrievalQuery,
            });
            if (existingDraft?.goal.trim() && existingDraft.goal.trim() !== outlineGoal.trim()) {
              context.userPrompt += `\n\n【作者保存的本章要求】\n${existingDraft.goal.trim()}\n这是作者对本章的补充或调整，具体要求优先于原章纲；仍可分多轮落实。`;
            }
            if (existingContent.trim()) {
              context.userPrompt += `\n\n【本章实际已写正文】\n${existingContent}\n从上述正文末尾接写，只输出新增内容。`;
            }
            if (instruction) context.userPrompt += `\n\n【作者本轮要求】\n${instruction}`;
            context.userPrompt += '\n\n仅输出新增正文，不输出章节编号或标题行；章节标题由编辑器单独管理。';
            return [
              { role: 'system' as const, content: context.systemPrompt },
              { role: 'user' as const, content: context.userPrompt },
            ];
          };
          const draft: NovelChapter = existingDraft ?? {
            id: makeId('chapter'), index: nextIndex, title: outlineChapter?.title || `第${nextIndex}章`,
            summary: '', goal: outlineGoal, planning, content: '', contentStatus: 'loaded',
            targetWords: outlineChapter?.targetWords,
            status: 'draft', aiGenerated: true, createdAt: nowIso(), updatedAt: nowIso(),
          };
          if (!existingDraft) get().addNovelChapter(novelId, draft);
          const jobId = resumeJob?.jobId ?? makeId('job-write');
          const startedAt = nowIso();
          const unchangedResume = Boolean(resumeJob && existingContent === resumeJob.accumulatedContent);
          const roundStartContent = unchangedResume ? (resumeJob?.roundStartContent ?? existingContent) : existingContent;
          let accumulated = existingContent;
          let expectedContent = existingContent;
          let streamed = '';
          let needsContinuation = false;
          let totalPromptTokens = resumeJob?.promptTokens ?? 0;
          let totalCompletionTokens = resumeJob?.completionTokens ?? 0;
          let bodyChanged = false;
          const patchJob = (patch: Partial<NovelGenerationJob>) => get().upsertNovelGenerationJob(novelId, {
            jobId, kind: 'write', mode: 'continue', updatedAt: nowIso(), ...patch,
          });
          patchJob({ status: 'running', startedAt, chapterId: draft.id, chapterIndex: nextIndex,
            targetChapterIndex: nextIndex, targetWords, finishChapter, roundStartContent,
            userInstruction: rawInstruction, chapterPlanning: planning, planId: effectivePlanId, branchId: effectiveBranchId,
            accumulatedContent: accumulated, currentStep: '正在写作本章', progress: 0,
          });
          const cancelled = () => lockOwner.signal.aborted || get().novels.find((item) => item.id === novelId)?.novelGenerationJobs?.find((item) => item.jobId === jobId)?.status === 'cancelled';
          const saveBody = (content: string) => {
            const current = get().novels.find((item) => item.id === novelId)?.chapters?.find((item) => item.id === draft.id);
            if (!current || current.content !== expectedContent || current.status !== 'draft') {
              bodyChanged = true;
              throw new Error('正文已被修改，本轮已停止；不会覆盖你的修改。');
            }
            get().updateNovelChapter(novelId, draft.id, { content });
            expectedContent = content;
          };
          beginNovelStream(novelId, draft.id, accumulated);
          try {
            // Older jobs could pause after the complete body was saved, waiting for a review.
            const alreadyWritten = unchangedResume && !resumeJob?.draftNeedsContinuation &&
              (resumeJob?.draftPendingReview || roundStartContent !== accumulated);
            if (!alreadyWritten) {
              const messages = fitWritingHistory(recentChapters, apiSettings, compose);
              patchJob({ loreSelection });
              let checkpointAt = Date.now();
              let checkpointChars = 0;
              needsContinuation = true;
              const completion = buildStoreCompletion(apiSettings, (delta) => {
                if (cancelled()) return;
                streamed += delta;
                appendNovelStreamDelta(novelId, draft.id, delta);
                options?.onDelta?.(delta);
                checkpointChars += delta.length;
                if (checkpointChars >= 600 || Date.now() - checkpointAt >= 1500) {
                  const partial = `${accumulated}${accumulated && streamed ? '\n\n' : ''}${streamed}`;
                  saveBody(partial);
                  patchJob({ accumulatedContent: partial, draftNeedsContinuation: true });
                  checkpointChars = 0; checkpointAt = Date.now();
                }
              }, lockOwner.signal);
              const result = await completion(messages, 'rewrite-write');
              totalPromptTokens += result.promptTokens ?? 0;
              totalCompletionTokens += result.completionTokens ?? 0;
              get().recordNovelContinuationUsage(novelId, 'rewrite-write', result.completionTokens ?? 0);
              patchJob({ promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, modelId: result.modelId });
              if (cancelled()) throw new Error('写作已停止，草稿已保留。');
              streamed = '';
              let appended: string;
              try {
                validateNovelChatResponse({ content: result.content, finishReason: result.finishReason });
                appended = appendChapterDraft(accumulated, result.content);
              } catch (error) {
                // A finished but invalid/repeated response is not an interrupted valid prefix.
                saveBody(accumulated);
                needsContinuation = false;
                throw error;
              }
              saveBody(appended);
              accumulated = appended;
              streamed = '';
              needsContinuation = isTruncationFinishReason(result.finishReason);
              patchJob({ accumulatedContent: accumulated, draftNeedsContinuation: needsContinuation });
              if (needsContinuation) throw new Error('本轮回复达到模型输出上限，正文已保留；可手动继续写作。');
            }
            await persistNovelChapter(novelId, get().novels.find((item) => item.id === novelId)!.chapters!.find((item) => item.id === draft.id)!);
            patchJob({ status: 'completed', progress: 1, currentStep: `本轮完成 · 新增${countChapterWords(accumulated.slice(roundStartContent.length))}字`,
              completedAt: nowIso(), accumulatedContent: accumulated, draftNeedsContinuation: false,
              lastError: '', durationMs: Date.now() - Date.parse(startedAt),
            });
            return draft.id;
          } catch (error) {
            if (streamed.trim() && !bodyChanged) {
              accumulated = `${accumulated}${accumulated ? '\n\n' : ''}${streamed}`;
              saveBody(accumulated);
            }
            patchJob({ status: cancelled() ? 'cancelled' : 'paused', currentStep: '本轮已暂停，已有正文保留',
              accumulatedContent: accumulated, draftNeedsContinuation: needsContinuation,
              lastError: error instanceof Error ? error.message : '生成中断', retryCount: (resumeJob?.retryCount ?? 0) + 1,
            });
            throw error;
          } finally {
            clearNovelStream(novelId, draft.id);
          }
        } finally {
          releaseNovelWriteLock(novelId, lockOwner);
        }
      },
undoNovelChapterLastRound: async (novelId, chapterId) => {
        if (isNovelMutationActive(novelId)) throw new Error('当前作品正在保存，请稍后再撤回。');
        const lockOwner = acquireNovelWriteLock(novelId, 'undo-writing-round');
        if (!lockOwner) throw new Error('请等待当前任务结束后再撤回。');
        try {
          await get().hydrateNovelChapterContent(chapterId);
          const novel = get().novels.find((item) => item.id === novelId);
          const chapter = novel?.chapters?.find((item) => item.id === chapterId);
          if (!chapter || chapter.status !== 'draft') throw new Error('只能撤回未定稿章节的最近一轮。');
          const job = novel?.novelGenerationJobs?.find((item) => item.kind === 'write' && item.chapterId === chapterId && item.roundStartContent !== undefined && item.accumulatedContent === chapter.content && item.roundStartContent !== item.accumulatedContent);
          if (!job) throw new Error('正文已被编辑或没有可撤回的生成轮次，请在编辑器中手动修改。');
          get().updateNovelChapter(novelId, chapterId, { content: job.roundStartContent! });
          set((current) => ({ novels: current.novels.map((item) => item.id === novelId ? {
            ...item, novelGenerationJobs: item.novelGenerationJobs?.filter((entry) => entry.jobId !== job.jobId),
          } : item) }));
          const restored = get().novels.find((item) => item.id === novelId)!.chapters!.find((item) => item.id === chapterId)!;
          await persistNovelChapter(novelId, restored);
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
resumeNovelGenerationJob: async (novelId, jobId) => {
        const job = get().novels.find((item) => item.id === novelId)
          ?.novelGenerationJobs?.find((item) => item.jobId === jobId);
        if (!job) throw new Error('任务不存在。');
        if (job.status !== 'paused' && job.status !== 'failed') throw new Error('只有暂停或失败的任务可以恢复。');
        if (job.kind !== 'write') {
          if (job.kind === 'batch') get().abandonNovelGenerationJob(novelId, jobId);
          throw new Error(job.kind === 'batch' ? '批量写作已移除，请在章节页面逐章创作。' : '此任务不支持章节生成恢复。');
        }
        return get().rewriteNovelNextChapter(novelId, { resumeJobId: jobId });
      },
abandonNovelGenerationJob: (novelId, jobId) => {
        abortNovelOperations(novelId, 'writing-round');
        const job = get().novels.find((item) => item.id === novelId)
          ?.novelGenerationJobs?.find((item) => item.jobId === jobId);
        if (!job) return;
        get().upsertNovelGenerationJob(novelId, {
          jobId, kind: job.kind, mode: job.mode, status: 'cancelled',
          currentStep: '用户已放弃任务（已生成草稿仍保留）', updatedAt: nowIso(), completedAt: nowIso(),
        });
      },
retryNovelGenerationJob: async (novelId, jobId) => {
        const job = get().novels.find((item) => item.id === novelId)
          ?.novelGenerationJobs?.find((item) => item.jobId === jobId);
        if (!job) throw new Error('任务不存在。');
        if (job.status !== 'paused' && job.status !== 'failed') throw new Error('只有暂停或失败的任务可以重试。');
        if (job.kind !== 'write') {
          if (job.kind === 'batch') get().abandonNovelGenerationJob(novelId, jobId);
          throw new Error(job.kind === 'batch' ? '批量写作已移除，请在章节页面逐章创作。' : '此任务不支持章节生成恢复。');
        }
        const retryDraft = job.chapterId
          ? get().novels.find((item) => item.id === novelId)?.chapters?.find((item) => item.id === job.chapterId)
          : undefined;
        if (retryDraft?.content.trim()) {
          throw new Error(`第${retryDraft.index}章已有未定稿草稿，请先处理后再重试。`);
        }
        if (job.chapterId) get().deleteNovelChapter(novelId, job.chapterId);
        get().abandonNovelGenerationJob(novelId, jobId);
        return get().rewriteNovelNextChapter(novelId, {
          planId: job.planId, branchId: job.branchId, userInstruction: job.userInstruction,
          planning: job.chapterPlanning, targetChapterIndex: job.targetChapterIndex, targetWords: job.targetWords, finishChapter: job.finishChapter,
        });
      },
upsertNovelGenerationJob: (novelId, job) => {
        const existing = get().novels
          .find((item) => item.id === novelId)?.novelGenerationJobs
          ?.find((item) => item.jobId === job.jobId);
        const fullJob: NovelGenerationJob = {
          ...existing,
          jobId: job.jobId,
          kind: job.kind,
          mode: job.mode,
          status: job.status ?? existing?.status ?? 'running',
          progress: job.progress ?? existing?.progress ?? 0,
          currentStep: job.currentStep ?? existing?.currentStep ?? '',
          startedAt: job.startedAt ?? existing?.startedAt ?? nowIso(),
          updatedAt: job.updatedAt ?? nowIso(),
          ...(job.lastError !== undefined ? { lastError: job.lastError } : {}),
          ...(job.resumeAt ? { resumeAt: job.resumeAt } : {}),
          ...(job.completedAt ? { completedAt: job.completedAt } : {}),
          ...(job.modelId ? { modelId: job.modelId } : {}),
          ...(job.promptTokens ? { promptTokens: job.promptTokens } : {}),
          ...(job.completionTokens ? { completionTokens: job.completionTokens } : {}),
          ...(job.durationMs ? { durationMs: job.durationMs } : {}),
          ...(job.chapterIndex !== undefined ? { chapterIndex: job.chapterIndex } : {}),
          ...(job.targetChapterIndex !== undefined ? { targetChapterIndex: job.targetChapterIndex } : {}),
          ...(job.targetWords !== undefined ? { targetWords: job.targetWords } : {}),
          ...(job.chapterId !== undefined ? { chapterId: job.chapterId } : {}),
          ...(job.segmentIndex !== undefined ? { segmentIndex: job.segmentIndex } : {}),
          ...(job.totalSegments !== undefined ? { totalSegments: job.totalSegments } : {}),
          ...(job.promptFingerprint !== undefined ? { promptFingerprint: job.promptFingerprint } : {}),
          ...(job.accumulatedContent !== undefined ? { accumulatedContent: job.accumulatedContent } : {}),
          ...(job.loreSelection !== undefined ? { loreSelection: job.loreSelection } : {}),
          ...(job.roundStartContent !== undefined ? { roundStartContent: job.roundStartContent } : {}),
          ...(job.finishChapter !== undefined ? { finishChapter: job.finishChapter } : {}),
          ...(job.draftNeedsContinuation !== undefined ? { draftNeedsContinuation: job.draftNeedsContinuation } : {}),
          ...(job.writingProgress !== undefined ? { writingProgress: job.writingProgress } : {}),
          ...(job.retryCount !== undefined ? { retryCount: job.retryCount } : {}),
          ...(job.contextTokens !== undefined ? { contextTokens: job.contextTokens } : {}),
          ...(job.userInstruction !== undefined ? { userInstruction: job.userInstruction } : {}),
          ...(job.chapterPlanning !== undefined ? { chapterPlanning: job.chapterPlanning } : {}),
          ...(job.planId !== undefined ? { planId: job.planId } : {}),
          ...(job.branchId !== undefined ? { branchId: job.branchId } : {}),
          ...(job.draftSteps !== undefined ? { draftSteps: job.draftSteps } : {}),
          ...(job.draftStepIndex !== undefined ? { draftStepIndex: job.draftStepIndex } : {}),
          ...(job.draftStepAttempts !== undefined ? { draftStepAttempts: job.draftStepAttempts } : {}),
          ...(job.draftPendingReview !== undefined ? { draftPendingReview: job.draftPendingReview } : {}),
          ...(job.draftRemaining !== undefined ? { draftRemaining: job.draftRemaining } : {}),
        };
        return set((s) => ({
          novels: s.novels.map((item) =>
            item.id === novelId
              ? {
                  ...item,
                  novelGenerationJobs: [
                    fullJob,
                    ...(item.novelGenerationJobs ?? []).filter((entry) => entry.jobId !== fullJob.jobId),
                  ].slice(0, 50),
                }
              : item,
          ),
        }));
      }
  };
}
