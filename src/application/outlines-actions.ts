import {
DEFAULT_NOVEL_CONTINUATION_SETTINGS,
} from '@/constants/novel-continuation';
import { resolveApiSettings } from '@/store/novel-normalization';
import {
generateOutline,
generateOutlineInVolumes,
getFinalChapters,
getNextChapterIndex
} from '@/services/novel-continuation-pipeline';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
NovelOutline,
NovelOutlinePatch,
NovelOutlineProposal
} from '@/types/tavern';
import {
resolveNovelOutlineOptions
} from '@/utils/novel-outline-options';
import {
applyNovelOutlinePatch,
cloneNovelOutline,
hashNovelOutline,
} from '@/utils/novel-outline-proposals';
import { getOutlineChapters } from '@/utils/novel-outline-structure';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'loadFinalChapterWindow' | 'nowIso' | 'makeId' | 'getNovelOutlineAtScope' | 'replaceNovelOutlineAtScope' | 'appendNovelOutlineVersion'>;
export function createOutlinesActions(context: Context): Pick<TavernActions, 'saveNovelOutlineAtScope' | 'clearNovelOutlineAtScope' | 'saveNovelOutlineProposal' | 'acceptNovelOutlineProposal' | 'rejectNovelOutlineProposal' | 'deleteNovelOutlineProposal' | 'deleteNovelOutlineVersion' | 'updateNovelContinuationSettings' | 'generateNovelOutline' | 'generateNovelOutlineForPlan'> {
  const { get, set, acquireNovelWriteLock, releaseNovelWriteLock, loadFinalChapterWindow, nowIso, makeId, getNovelOutlineAtScope, replaceNovelOutlineAtScope, appendNovelOutlineVersion } = context;
  return {
saveNovelOutlineAtScope: (novelId, scopeId, outline, reason) => {
        if (scopeId !== 'novel') return;
        set((state) => ({
          novels: state.novels.map((novel) => {
            if (novel.id !== novelId) return novel;
            const next = replaceNovelOutlineAtScope(novel, scopeId, cloneNovelOutline(outline));
            return next
              ? appendNovelOutlineVersion(next, scopeId, outline, 'manual', reason)
              : novel;
          }),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
      },
clearNovelOutlineAtScope: (novelId, scopeId, reason) => {
        if (scopeId !== 'novel') return;
        set((state) => ({
          novels: state.novels.map((novel) => {
            if (novel.id !== novelId) return novel;
            const previous = getNovelOutlineAtScope(novel, scopeId);
            const cleared = replaceNovelOutlineAtScope(novel, scopeId, undefined);
            if (!cleared) return novel;
            const next = previous
              ? appendNovelOutlineVersion(cleared, scopeId, previous, 'manual', reason ?? '清空前快照')
              : { ...cleared, updatedAt: new Date().toISOString() };
            return {
              ...next,
              outlineProposals: (next.outlineProposals ?? []).map((proposal) =>
                proposal.scopeId === scopeId && proposal.status === 'pending'
                  ? { ...proposal, status: 'conflicted', error: '大纲已被清空，请重新生成提案。', updatedAt: new Date().toISOString() }
                  : proposal,
              ),
            };
          }),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
      },
saveNovelOutlineProposal: (novelId, input): string | null => {
        const current = get().novels.find((item) => item.id === novelId);
        if (!current) return null;

        const scopeId = input.scopeId ?? 'novel';
        if (scopeId !== 'novel') return null;
        const currentOutline = getNovelOutlineAtScope(current, scopeId);
        const baseOutline = currentOutline ?? {
          summary: '',
          volumes: [],
          updatedAt: new Date(0).toISOString(),
        };
        const baseHash = hashNovelOutline(baseOutline);
        const candidate = cloneNovelOutline(input.candidateOutline);
        const currentVolumeIds = new Set((currentOutline?.volumes ?? []).map((volume) => volume.id));
        const candidateVolume = input.targetVolumeId
          ? candidate.volumes.find((volume) => volume.id === input.targetVolumeId)
          : undefined;
        let patch: NovelOutlinePatch;
        if (
          (input.operation === 'reshape' || (input.operation === 'revise' && !input.targetChapterIndexes?.length))
          && candidateVolume
          && currentOutline?.volumes.some((volume) => volume.id === candidateVolume.id)
        ) {
          // A reshape may add/remove chapters, which can shift every following
          // volume's chapter indexes. Keep the normalized full candidate so the
          // accept step cannot leave duplicate indexes in later volumes.
          patch = { op: 'replace_outline', outline: candidate, beforeHash: baseHash };
        } else if (input.appendVolumes && currentOutline) {
          patch = {
            op: 'append_volumes',
            volumes: candidate.volumes.filter((volume) => !currentVolumeIds.has(volume.id)),
            beforeHash: baseHash,
          };
        } else if (input.operation === 'append' && candidateVolume && currentOutline?.volumes.some((volume) => volume.id === candidateVolume.id)) {
          const currentVolume = currentOutline.volumes.find((volume) => volume.id === candidateVolume.id)!;
          const existingIndexes = new Set(currentVolume.chapters.map((chapter) => chapter.index));
          const chapters = candidateVolume.chapters.filter((chapter) => !existingIndexes.has(chapter.index));
          patch = {
            op: 'append_chapters',
            volumeId: candidateVolume.id,
            chapters,
            beforeHash: baseHash,
          };
        } else if (input.operation === 'append' && !input.targetVolumeId && currentOutline) {
          const existingIndexes = new Set((currentOutline.chapters ?? []).map((chapter) => chapter.index));
          patch = {
            op: 'append_chapters',
            chapters: (candidate.chapters ?? []).filter((chapter) => !existingIndexes.has(chapter.index)),
            beforeHash: baseHash,
          };
        } else if (input.operation === 'revise' && candidateVolume && currentOutline?.volumes.some((volume) => volume.id === candidateVolume.id) && input.targetChapterIndexes?.length) {
          const selected = new Set(input.targetChapterIndexes);
          patch = {
            op: 'update_selected_chapters',
            volumeId: candidateVolume.id,
            chapterIndexes: [...selected],
            chapters: candidateVolume.chapters.filter((chapter) => selected.has(chapter.index)),
            beforeHash: baseHash,
          };
        } else if (input.operation === 'revise' && !input.targetVolumeId && currentOutline && input.targetChapterIndexes?.length) {
          const selected = new Set(input.targetChapterIndexes);
          patch = {
            op: 'update_selected_chapters',
            chapterIndexes: [...selected],
            chapters: (candidate.chapters ?? []).filter((chapter) => selected.has(chapter.index)),
            beforeHash: baseHash,
          };
        } else if (input.operation === 'reorder' && candidateVolume && currentOutline?.volumes.some((volume) => volume.id === candidateVolume.id)) {
          patch = {
            op: 'reorder_chapters',
            volumeId: candidateVolume.id,
            chapterIndexes: candidateVolume.chapters.map((chapter) => chapter.index),
            beforeHash: baseHash,
          };
        } else if (input.operation === 'reorder' && !input.targetVolumeId && currentOutline) {
          patch = {
            op: 'reorder_chapters',
            chapterIndexes: (candidate.chapters ?? []).map((chapter) => chapter.index),
            beforeHash: baseHash,
          };
        } else if (candidateVolume && currentOutline?.volumes.some((volume) => volume.id === candidateVolume.id)) {
          patch = {
            op: 'update_volume',
            volumeId: candidateVolume.id,
            volume: candidateVolume,
            beforeHash: baseHash,
          };
        } else {
          patch = { op: 'replace_outline', outline: candidate, beforeHash: baseHash };
        }

        if ((patch.op === 'append_chapters' || patch.op === 'update_selected_chapters') && patch.chapters.length === 0) {
          return null;
        }

        const timestamp = new Date().toISOString();
        const proposalId = makeId('outline-proposal');
        const proposal: NovelOutlineProposal = {
          id: proposalId,
          scopeId,
          operation: input.operation,
          prompt: input.prompt.trim(),
          baseHash,
          baseVersionId: [...(current.outlineVersions ?? [])]
            .reverse()
            .find((version) => version.scopeId === scopeId)?.id,
          patch,
          status: 'pending',
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(input.tokens !== undefined ? { tokens: input.tokens } : {}),
          createdAt: timestamp,
          updatedAt: timestamp,
        };

        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...novel,
                  outlineProposals: [
                    ...(novel.outlineProposals ?? []).map((item) =>
                      item.status === 'pending'
                        ? { ...item, status: 'rejected' as const, error: '已由更新的提案替代。', updatedAt: timestamp }
                        : item,
                    ),
                    proposal,
                  ].slice(-20),
                  updatedAt: timestamp,
                }
              : novel,
          ),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
        return proposalId;
      },
acceptNovelOutlineProposal: (novelId, proposalId) => {
        const current = get().novels.find((item) => item.id === novelId);
        const proposal = current?.outlineProposals?.find((item) => item.id === proposalId);
        if (!current || !proposal) return { ok: false, reason: 'missing' as const };
        if (proposal.status !== 'pending') return { ok: false, reason: 'invalid' as const };
        if (proposal.scopeId !== 'novel') return { ok: false, reason: 'invalid' as const };

        const currentOutline = getNovelOutlineAtScope(current, proposal.scopeId);
        const currentHash = hashNovelOutline(currentOutline ?? {
          summary: '',
          volumes: [],
          updatedAt: new Date(0).toISOString(),
        });
        if (currentHash !== proposal.baseHash) {
          const timestamp = new Date().toISOString();
          set((state) => ({
            novels: state.novels.map((novel) =>
              novel.id === novelId
                ? {
                    ...novel,
                    outlineProposals: (novel.outlineProposals ?? []).map((item) =>
                      item.id === proposalId
                        ? { ...item, status: 'conflicted', error: '大纲在生成提案后发生了变化，请基于最新版本重新生成。', updatedAt: timestamp }
                        : item,
                    ),
                    updatedAt: timestamp,
                  }
              : novel,
            ),
          }));
          const updated = get().novels.find((item) => item.id === novelId);
          if (updated) {
            
          }
          return { ok: false, reason: 'conflict' as const };
        }

        const nextOutline = applyNovelOutlinePatch(currentOutline, proposal.patch);
        if (!nextOutline) return { ok: false, reason: 'invalid' as const };
        const replaced = replaceNovelOutlineAtScope(current, proposal.scopeId, nextOutline);
        if (!replaced) return { ok: false, reason: 'invalid' as const };
        const versioned = appendNovelOutlineVersion(
          replaced,
          proposal.scopeId,
          nextOutline,
          'ai_accept',
          `采纳大纲提案：${proposal.prompt}`,
          proposal.id,
        );
        const timestamp = new Date().toISOString();
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...versioned,
                  outlineProposals: (versioned.outlineProposals ?? []).map((item) =>
                    item.id === proposalId ? { ...item, status: 'accepted', updatedAt: timestamp } : item,
                  ),
                  updatedAt: timestamp,
                }
              : novel,
          ),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
        return { ok: true as const };
      },
rejectNovelOutlineProposal: (novelId, proposalId) => {
        const timestamp = new Date().toISOString();
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...novel,
                  outlineProposals: (novel.outlineProposals ?? []).map((item) =>
                    item.id === proposalId && item.status === 'pending'
                      ? { ...item, status: 'rejected', updatedAt: timestamp }
                      : item,
                  ),
                  updatedAt: timestamp,
                }
              : novel,
          ),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
      },
deleteNovelOutlineProposal: (novelId, proposalId) => {
        const current = get().novels.find((item) => item.id === novelId);
        if (!current?.outlineProposals?.some((proposal) => proposal.id === proposalId)) {
          return;
        }
        const timestamp = new Date().toISOString();
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...novel,
                  outlineProposals: (novel.outlineProposals ?? []).filter((proposal) => proposal.id !== proposalId),
                  updatedAt: timestamp,
                }
              : novel,
          ),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
      },
deleteNovelOutlineVersion: (novelId, versionId) => {
        const current = get().novels.find((item) => item.id === novelId);
        if (!current?.outlineVersions?.some((version) => version.id === versionId)) {
          return;
        }
        const timestamp = new Date().toISOString();
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...novel,
                  outlineVersions: (novel.outlineVersions ?? []).filter((version) => version.id !== versionId),
                  updatedAt: timestamp,
                }
              : novel,
          ),
        }));
        const updated = get().novels.find((item) => item.id === novelId);
        if (updated) {
          
        }
      },
updateNovelContinuationSettings: (novelId, updates) =>
        set((state) => ({
          novels: state.novels.map((novel) =>
            novel.id === novelId
              ? {
                  ...novel,
                  continuationSettings: {
                    ...DEFAULT_NOVEL_CONTINUATION_SETTINGS,
                    ...novel.continuationSettings,
                    outlineWordsPerChapter: novel.continuationSettings?.outlineWordsPerChapter ?? novel.continuationSettings?.targetWords ?? DEFAULT_NOVEL_CONTINUATION_SETTINGS.targetWords,
                    ...updates,
                    ...(typeof updates.recentProseChars === 'number' ? { recentProseChars: Number.isFinite(updates.recentProseChars) && updates.recentProseChars >= 1 ? Math.min(100_000, Math.round(updates.recentProseChars)) : (novel.continuationSettings?.recentProseChars ?? DEFAULT_NOVEL_CONTINUATION_SETTINGS.recentProseChars) } : {}),
                    ...(typeof updates.targetWords === 'number' ? { targetWords: Number.isFinite(updates.targetWords) && updates.targetWords >= 400 ? Math.min(20_000, Math.round(updates.targetWords)) : (novel.continuationSettings?.targetWords ?? DEFAULT_NOVEL_CONTINUATION_SETTINGS.targetWords) } : {}),
                  },
                  updatedAt: new Date().toISOString(),
                }
              : novel,
          ),
        })),
generateNovelOutline: async (novelId, options) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'generateNovelOutline');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'outline',
        });
        const outlineOptions = resolveNovelOutlineOptions(novel, options);
        const nextIndex = outlineOptions.startChapterIndex ?? getNextChapterIndex(novel);
        const { startChapterIndex: _startChapterIndex, ...outlineRequest } = outlineOptions;

        const jobId = makeId('job-outline');
        const startedAt = nowIso();
        get().upsertNovelGenerationJob(novelId, {
          jobId,
          kind: 'outline',
          mode: 'continue',
          status: 'running',
          progress: 0,
          currentStep: '规划后续卷章',
          startedAt,
          updatedAt: startedAt,
        });

        try {
          const { outline, tokens } = await generateOutlineInVolumes({
            contentBans: state.contentStyleSettings.bans,
            signal: lockOwner.signal,
            apiSettings,
            novel,
            nextChapterIndex: nextIndex,
            analysis: novel.novelStoryAnalysis ?? null,
            targetChapterCount: outlineOptions.targetChapterCount ?? 12,
            ...outlineRequest,
            onProgress: (completedChapters, totalChapters, currentVolume) => {
              get().upsertNovelGenerationJob(novelId, {
                jobId,
                kind: 'outline',
                mode: 'continue',
                status: 'running',
                progress: totalChapters > 0 ? completedChapters / totalChapters : 0,
                currentStep: `第${currentVolume}卷：已完成 ${completedChapters}/${totalChapters} 章`,
                updatedAt: nowIso(),
              });
            },
          });

          get().recordNovelContinuationUsage(novelId, 'outline', tokens);
          const proposalId = get().saveNovelOutlineProposal(novelId, {
            scopeId: 'novel',
            operation: novel.outline ? 'revise' : 'create',
            prompt: outlineOptions.userBrief ?? '根据当前项目设定生成全书大纲',
            candidateOutline: outline,
            tokens,
          });

          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'outline',
            mode: 'continue',
            status: 'completed',
            progress: 1,
            currentStep: proposalId ? '大纲提案已生成，等待确认' : '大纲提案生成失败',
            completedAt: nowIso(),
            updatedAt: nowIso(),
          });
        } catch (error) {
          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'outline',
            mode: 'continue',
            status: 'failed',
            lastError: error instanceof Error ? error.message : '大纲生成失败',
            updatedAt: nowIso(),
          });
          throw error;
        }
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
generateNovelOutlineForPlan: async (novelId, planId, options) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'generateNovelOutlineForPlan');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }

        const plan = (novel.novelContinuationPlans ?? []).find(
          (item) => item.planId === planId && item.status === 'active',
        );
        if (!plan) {
          throw new Error('该路线已失效，请重新推演并选择路线。');
        }

        const forecast = (novel.novelForecasts ?? []).find(
          (item) => item.forecastId === plan.forecastId,
        );
        const route = forecast?.routes.find((item) => item.routeId === plan.routeId);
        if (!route || forecast?.status !== 'active') throw new Error('所选路线已失效，请重新推演。');

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'outline',
        });
        const planned = getOutlineChapters(novel.outline);
        const nextIndex = Math.max(getNextChapterIndex(novel), (planned.at(-1)?.index ?? 0) + 1);
        const guide = forecast.userGuide;
        const userBrief = [
          guide.endingPreference && `剧情走向：${guide.endingPreference}`,
          guide.targetLength && `预计篇幅：${guide.targetLength}`,
          guide.mustKeep && `必须保留：${guide.mustKeep}`,
          guide.mustAvoid && `禁止发生：${guide.mustAvoid}`,
          ...planned.slice(-2).map((chapter) => `已有章纲（计划）第${chapter.index}章《${chapter.title}》：${chapter.goal}`),
          options?.userBrief,
        ].filter(Boolean).join('\n');

        const jobId = makeId('job-outline');
        const startedAt = nowIso();
        get().upsertNovelGenerationJob(novelId, {
          jobId,
          kind: 'outline',
          mode: 'continue',
          status: 'running',
          progress: 0,
          currentStep: `依据《${route.title}》规划大纲`,
          startedAt,
          updatedAt: startedAt,
        });

        try {
          const { source, chapters } = await loadFinalChapterWindow(novelId, getFinalChapters(novel).slice(-4));
          const { outline, tokens } = await generateOutline({
            contentBans: state.contentStyleSettings.bans,
            signal: lockOwner.signal,
            apiSettings,
            novel: source,
            recentChapters: chapters,
            nextChapterIndex: nextIndex,
            route,
            analysis: source.novelStoryAnalysis ?? null,
            ...options,
            userBrief,
          });

          get().recordNovelContinuationUsage(novelId, 'outline', tokens);

          // 合并到现有大纲：追加为新卷（保留既有卷章），编号已从下一章开始连续。
          const existing = novel.outline;
          const merged: NovelOutline = existing
            ? {
                ...existing,
                summary: existing.summary || outline.summary,
                volumes: [...existing.volumes, ...outline.volumes],
                updatedAt: new Date().toISOString(),
              }
            : outline;
          const proposalId = get().saveNovelOutlineProposal(novelId, {
            scopeId: 'novel',
            operation: 'append',
            prompt: options?.userBrief || `依据路线《${route.title}》追加大纲`,
            candidateOutline: merged,
            appendVolumes: true,
            tokens,
          });
          if (!proposalId) throw new Error('追加大纲提案保存失败，请重试。');

          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'outline',
            mode: 'continue',
            status: 'completed',
            progress: 1,
            currentStep: '追加大纲提案已生成，等待确认',
            completedAt: nowIso(),
            updatedAt: nowIso(),
          });
        } catch (error) {
          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'outline',
            mode: 'continue',
            status: 'failed',
            lastError: error instanceof Error ? error.message : '大纲生成失败',
            updatedAt: nowIso(),
          });
          throw error;
        }
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      }
  };
}
