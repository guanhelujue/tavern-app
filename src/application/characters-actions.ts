import { commitNovelCommand } from './novel-command';
import {
normalizeCharacterCardAppearanceId
} from '@/constants/character-card-appearances';
import {
acceptCharacterFilingCandidate,
dismissCharacterFilingCandidate,
getRecentFilingSourceNames,
recordCharacterFilingTurn,
upsertCharacterFilingCandidate
} from '@/domain/character/filing';
import { saveCharacterRuntime,updateCharacterScope } from '@/features/character-dossier-v2/character-runtime';
import { detachCharacterBiographies,normalizeNovel,resolveApiSettings,resolveNovelAgentApiSettings } from '@/store/novel-normalization';
import {
deleteCharacterBiographyCollection
} from '@/services/character-biography-storage';
import {
enrichCharactersFromText,
} from '@/services/novel-character-enrich';
import {
getFinalChapters
} from '@/services/novel-continuation-pipeline';
import { reuseNovelRequest } from '@/services/novel-coordinator';
import {
EMPTY_SYNC_REPORT,
syncStoryAnalysisToKnowledgeBase,
} from '@/services/novel-knowledge-sync';
import {
applyNovelRelationInference,
inferNovelCastRelations
} from '@/services/novel-relation-inference';
import {
isStoryAnalysisFresh
} from '@/services/novel-story-state';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import { ensureNovelDossiers,syncDossiersWithCast } from '@/utils/novel-dossiers';
import { buildLoreSummarySourceHash,ensureNovelLoreCollections,ensureNovelLoreEntries } from '@/utils/novel-lore';
import { queueLoreSummaryRepair } from '@/features/novel-knowledge/lore-summary-repair';
import { retainLoreMapEntries } from '@/utils/novel-maps';
import {
mirrorProtagonistToPlayerFields
} from '@/utils/novel-player';
import {
stripCastRelationsToSubject
} from '@/utils/novel-relations';
import {
normalizeNovelConversation,
} from '@/utils/session-config';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'buildStoreCompletion' | 'nowIso' | 'makeId' | 'filingScope' | 'discoverKnownFilingCandidates'>;
export function createCharactersActions(context: Context): Pick<TavernActions, 'syncNovelKnowledgeBase' | 'enrichNovelCharacters' | 'updateNovelCharacterSeeds' | 'generateNovelSupportingCharacters' | 'updateNovelCharacterCardAppearanceId' | 'updateNovelCharacterRuntime' | 'initializeNovelCharacterFiling' | 'recordNovelCharacterFilingTurn' | 'refreshNovelCharacterFiling' | 'dismissNovelCharacterCandidate' | 'acceptNovelCharacterCandidate' | 'updateNovelCharacterDossiers' | 'updateNovelLoreEntries' | 'updateNovelLoreCollections' | 'updateNovelCastCharacters' | 'inferNovelCharacterRelations' | 'deleteNovelKnowledgeCharacter'> {
  const { get, set, acquireNovelWriteLock, releaseNovelWriteLock, buildStoreCompletion, nowIso, makeId, filingScope, discoverKnownFilingCandidates } = context;
  return {
syncNovelKnowledgeBase: (novelId, options) => {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);
        if (!novel) {
          return { ...EMPTY_SYNC_REPORT };
        }
        const scope = filingScope(novel);
        const scopedNovel = { ...novel, cast: scope.cast, characterDossiers: scope.owner.characterDossiers, loreEntries: scope.owner.loreEntries, novelStoryAnalysis: scope.analysis };
        const next = syncStoryAnalysisToKnowledgeBase(scopedNovel, {
          nsfwEnabled: true,
          refreshGenerated: options?.refreshGenerated,
          characterFiling: scope.filing,
          filingRound: scope.filing.round,
          sourceCharacterNames: scope.filing.round === 0 ? undefined : getRecentFilingSourceNames(scope.filing, scope.cast),
        });
        const timestamp = nowIso();
        set((s) => ({
          novels: s.novels.map((item) =>
            item.id === novelId
              ? {
                  ...item,
                  cast: next.cast,
                  characterDossiers: next.characterDossiers,
                  loreEntries: next.loreEntries,
                  characterFiling: next.characterFiling,
                  relationGraphs: [],
                  updatedAt: timestamp,
                }
              : item,
          ),
        }));
        return {
          ...next.report,
          addedNodes: 0,
          addedEdges: 0,
          skippedEdges: 0,
          hasMainGraph: false,
        };
      },
enrichNovelCharacters: async (novelId, options) => {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }
        const analysis = novel.novelStoryAnalysis ?? null;
        if (!analysis || analysis.characters.length === 0) {
          throw new Error('请先定稿含有角色的章节，再完善角色档案。');
        }

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'character',
        });


        const lockOwner = acquireNovelWriteLock(novelId, 'enrich');
        if (!lockOwner) {
          const alreadyRunning = get()
            .novels.find((item) => item.id === novelId)
            ?.novelGenerationJobs?.some((job) => job.kind === 'enrich' && job.status === 'running');
          if (alreadyRunning) {
            return { enriched: 0 };
          }
          throw new Error('该小说正在执行其他状态任务，请稍后再试。');
        }

        const completion = buildStoreCompletion(apiSettings, undefined, lockOwner.signal);
        const jobId = makeId('job-enrich');
        const startedAt = nowIso();
        const nsfwEnabled = true;

        get().upsertNovelGenerationJob(novelId, {
          jobId,
          kind: 'enrich',
          mode: 'continue',
          status: 'running',
          progress: 0,
          currentStep: '准备检索',
          startedAt,
          updatedAt: startedAt,
        });

        try {
          await Promise.all(getFinalChapters(novel).map((chapter) =>
            get().hydrateNovelChapterContent(chapter.id),
          ));
          const hydratedNovel = get().novels.find((item) => item.id === novelId) ?? novel;
          const finalChapters = getFinalChapters(hydratedNovel);
          if (finalChapters.some((chapter) => chapter.contentStatus === 'loading' || chapter.contentStatus === 'error')) {
            throw new Error('正文尚未加载完成，请稍后再试。');
          }
          const result = await enrichCharactersFromText({
            completion,
            novelName: novel.name,
            chapters: finalChapters.map((chapter) => ({
              index: chapter.index,
              content: chapter.content,
            })),
            characters: analysis.characters,
            nsfwEnabled,
          });

          // 幂等合并：按 id 覆盖非空字段，用户种子（sfwSeed/nsfwSeed）始终保留。
          const enrichedById = new Map(
            result.characters.map((character) => [character.id, character]),
          );
          const nextCharacters = analysis.characters.map((character) => {
            if (character.lockedByUser || character.locked) return character;
            const delta = enrichedById.get(character.id);
            if (!delta) {
              return character;
            }
            const merged: typeof character = { ...character };
            for (const field of [
              'appearance',
              'personality',
              'speechStyle',
              'background',
              'motivation',
              'affiliation',
            ] as const) {
              const value = delta[field];
              if (typeof value === 'string' && value.trim()) {
                merged[field] = value;
              }
            }
            if (Array.isArray(delta.evidence) && delta.evidence.length > 0) {
              merged.evidence = delta.evidence;
            }
            if (delta.privacy && nsfwEnabled) {
              merged.privacy = delta.privacy;
            }
            return merged;
          });

          if (result.characters.length > 0) {
            const timestamp = nowIso();
            set((s) => ({
              novels: s.novels.map((item) =>
                item.id === novelId
                  ? {
                      ...item,
                      novelStoryAnalysis: {
                        ...item.novelStoryAnalysis!,
                        characters: nextCharacters,
                        manifest: {
                          ...item.novelStoryAnalysis!.manifest,
                          updatedAt: timestamp,
                        },
                      },
                      updatedAt: timestamp,
                    }
                  : item,
              ),
            }));
          }

          if (result.promptTokens + result.completionTokens > 0) {
            get()
              .recordNovelContinuationUsage(novelId, 'enrich', result.promptTokens + result.completionTokens);
          }

          // 增强后刷新知识库角色卡（仅自动生成的卡；用户编辑过的卡不动）。
          try {
            get().syncNovelKnowledgeBase(novelId);
          } catch {
            // 知识库同步失败不阻断增强任务。
          }

          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'enrich',
            mode: 'continue',
            status: 'completed',
            progress: 1,
            currentStep: '增强完成',
            completedAt: nowIso(),
            updatedAt: nowIso(),
          });

          options?.onProgress?.('完成');
          return { enriched: result.characters.length };
        } catch (error) {
          const message = error instanceof Error ? error.message : '角色档案增强失败';
          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'enrich',
            mode: 'continue',
            status: 'failed',
            lastError: message,
            updatedAt: nowIso(),
          });
          throw error;
        } finally {
          releaseNovelWriteLock(novelId, lockOwner);
        }
      },
updateNovelCharacterSeeds: (novelId, characterId, seeds) => {
        const timestamp = nowIso();
        set((s) => ({
          novels: s.novels.map((item) => {
            if (item.id !== novelId || !item.novelStoryAnalysis) {
              return item;
            }
            return {
              ...item,
              novelStoryAnalysis: {
                ...item.novelStoryAnalysis,
                characters: item.novelStoryAnalysis.characters.map((character) =>
                  character.id === characterId
                    ? {
                        ...character,
                        ...(seeds.sfwSeed !== undefined ? { sfwSeed: seeds.sfwSeed } : {}),
                        ...(seeds.nsfwSeed !== undefined ? { nsfwSeed: seeds.nsfwSeed } : {}),
                      }
                    : character,
                ),
                manifest: { ...item.novelStoryAnalysis.manifest, updatedAt: timestamp },
              },
              updatedAt: timestamp,
            };
          }),
        }));
      },
generateNovelSupportingCharacters: async (novelId, options) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'generateNovelSupportingCharacters');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);
        if (!novel) {
          throw new Error('小说不存在。');
        }

        const source = options?.source ?? 'current-reply';

        const activeWorldCast = novel.cast ?? [];

        const msgs = state.novelConversations[novelId] ?? [];
        // Find the latest assistant reply
        const lastAssistant = [...msgs]
          .reverse()
          .find((m) => m.role === 'assistant' && m.content.trim());
        if (!lastAssistant && source === 'current-reply') {
          throw new Error('没有找到最新的 AI 回复。');
        }

        const finalChapters = getFinalChapters(novel);
        const currentChapterLabel = state.novelConversationMeta[novelId]?.currentChapter?.trim() || '';
        const matchingChapter = currentChapterLabel
          ? finalChapters.find(
              (chapter) =>
                chapter.title.trim() === currentChapterLabel ||
                `第${chapter.index}章` === currentChapterLabel,
            )
          : undefined;
        const fallbackChapter = finalChapters[finalChapters.length - 1];
        const sourceSections =
          source === 'current-reply'
            ? lastAssistant
              ? [{ label: '当前回复', content: lastAssistant.content }]
              : []
            : source === 'current-chapter'
              ? [matchingChapter ?? fallbackChapter]
                  .filter(Boolean)
                  .map((chapter) => ({
                    label: `第${chapter.index}章 ${chapter.title}`.trim(),
                    content: chapter.content,
                  }))
              : finalChapters.map((chapter) => ({
                  label: `第${chapter.index}章 ${chapter.title}`.trim(),
                  content: chapter.content,
                }));

        if (sourceSections.length === 0) {
          if (lastAssistant) {
            sourceSections.push({ label: '当前回复', content: lastAssistant.content });
          } else {
            throw new Error('没有找到可导入的正文。');
          }
        }

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'character' });
        const framework = {
          playerName: novel.playerName,
          playerPersona: novel.playerPersona ?? '',
          playerMotive: novel.playerMotive ?? '',
          playerGender: novel.playerGender ?? '',
          playerAge: novel.playerAge ?? '',
          playerProfession: novel.playerProfession ?? '',
          playerHeight: novel.playerHeight ?? '',
          playerWeight: novel.playerWeight ?? '',
          playerAppearance: novel.playerAppearance ?? '',
          playerPersonality: novel.playerPersonality ?? '',
          playerSpeechStyle: novel.playerSpeechStyle ?? '',
          playerBackground: novel.playerBackground ?? '',
          playerHabits: novel.playerHabits ?? '',
          playerStrengths: novel.playerStrengths ?? '',
          playerWeaknesses: novel.playerWeaknesses ?? '',
          playerSecrets: novel.playerSecrets ?? '',
          worldName: novel.worldName ?? '',
          worldEra: novel.worldEra ?? '',
          worldConflict: novel.worldConflict ?? '',
          worldTone: novel.worldTone ?? '',
          mainPlot: novel.mainPlot ?? '',
          initialStoryState: novel.initialStoryState ?? '',
          gameRules: novel.gameRules ?? '',
        };

        const { generateSupportingCharacters } =
          await import('@/services/novel-create-ai');

        const analysis = novel.novelStoryAnalysis;
        const useAnalysisCandidates =
          source === 'all-text' &&
          analysis &&
          isStoryAnalysisFresh(analysis, finalChapters) &&
          analysis.characters.length > 0;
        const candidateHints = useAnalysisCandidates
          ? analysis.characters
              .filter(
                (character) =>
                  character.name.trim() &&
                  !/主角|主人公/.test(character.role || ''),
              )
              .map((character) => ({
                name: character.name.trim(),
                role: character.role.trim(),
                evidence: [
                  ...analysis.relationships
                    .filter((relation) =>
                      relation.fromCharacter === character.name || relation.toCharacter === character.name)
                    .map((relation) =>
                      `人物关系：${relation.fromCharacter} → ${relation.toCharacter} · ${relation.relation}${relation.description ? `（${relation.description}）` : ''}`),
                  ...(character.evidence ?? []),
                ].slice(0, 3),
                sourceLabel: character.evidence?.length ? '正文分析' : undefined,
              }))
          : undefined;

        const generated = await generateSupportingCharacters({
            signal: lockOwner.signal,
          apiSettings,
          novelCreateMaxTokens: state.generationSettings.novelCreateMaxTokens,
          novelName: novel.name,
          intro: novel.shortIntro || novel.detailedIntro || '',
          framework,
          existingCast: activeWorldCast,
          recentReplyContent: lastAssistant?.content ?? sourceSections[0]?.content ?? '',
          currentChapter: currentChapterLabel || undefined,
          nsfwEnabled: true,
          styleProfile: novel.novelStoryAnalysis?.styleProfile,
          loreEntries: novel.loreEntries,
          sourceSections,
          candidateHints,
          onUsage: (usage) => {
            if (usage.completionTokens > 0) {
              get()
                .recordNovelContinuationUsage(novelId, 'create-supporting', usage.completionTokens);
            }
          },
        });

        if (options?.previewOnly) {
          return generated;
        }

        // Add to novel cast（按姓名去重，避免重复提取同一角色造成空壳堆积）。
        set((s) => {
          const target = s.novels.find((item) => item.id === novelId);
          if (!target) {
            return s;
          }
          const existingCast = target.cast ?? [];
          const existingNames = new Set(
            existingCast.map((c) => c.name.trim().toLowerCase()).filter(Boolean),
          );
          const fresh = generated.filter(
            (c) => !existingNames.has(c.name.trim().toLowerCase()),
          );
          const timestamp = new Date().toISOString();

          return {
            novels: s.novels.map((item) =>
              item.id === novelId
                ? {
                    ...item,
                    cast: [...existingCast, ...fresh],
                    updatedAt: timestamp,
                  }
                : item,
            ),
          };
        });

        return generated;
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
updateNovelCharacterCardAppearanceId: (novelId, appearanceId) =>
        set((state) => {
          const timestamp = new Date().toISOString();
          const nextId = normalizeCharacterCardAppearanceId(appearanceId);

          return {
            novels: state.novels.map((novel) =>
              novel.id === novelId
                ? normalizeNovel({
                    ...novel,
                    characterCardAppearanceId: nextId,
                    updatedAt: timestamp,
                  })
                : novel,
            ),
          };
        }),
updateNovelCharacterRuntime: (novelId, characterId, input) =>
        set((state) => ({ novels: state.novels.map((novel) => {
          if (novel.id !== novelId) return novel;
          const next = saveCharacterRuntime(novel, characterId, input);
          const scope = filingScope(next);
          return updateCharacterScope(next, { characterFiling: discoverKnownFilingCandidates(next, scope.filing) });
        }) })),
initializeNovelCharacterFiling: (novelId) => {
        set((state) => ({ novels: state.novels.map((novel) => {
          if (novel.id !== novelId) return novel;
          const scope = filingScope(novel);
          if (scope.owner.characterFiling) return novel;
          return updateCharacterScope(novel, { characterFiling: discoverKnownFilingCandidates(novel, scope.filing) });
        }) }));
        const novel = get().novels.find((item) => item.id === novelId);
        if (!novel) return;
        const scope = filingScope(novel);
        if (!scope.filing.refreshError && Math.floor(scope.filing.round / 10) > Math.floor(scope.filing.lastRefreshRound / 10)) {
          void get().refreshNovelCharacterFiling(novelId, scope.worldId).catch((error) => console.warn('[character-filing]', error));
        }
      },
recordNovelCharacterFilingTurn: (novelId, turnId, text, worldId) => {
        let shouldRefresh = false;
        let recordedWorldId: string | null = null;
        set((state) => ({ novels: state.novels.map((novel) => {
          if (novel.id !== novelId) return novel;
          const scope = filingScope(novel, worldId);
          recordedWorldId = scope.worldId;
          const initial = scope.owner.characterFiling ? scope.filing : discoverKnownFilingCandidates(novel, scope.filing, scope.worldId);
          const next = recordCharacterFilingTurn(initial, turnId, text, scope.cast);
          shouldRefresh = next.round > initial.round && next.round % 10 === 0;
          return next === initial && scope.owner.characterFiling ? novel : updateCharacterScope(novel, { characterFiling: next });
        }) }));
        if (shouldRefresh) void get().refreshNovelCharacterFiling(novelId, recordedWorldId).catch((error) => console.warn('[character-filing]', error));
      },
refreshNovelCharacterFiling: async (novelId, worldId) => {
        const novel = get().novels.find((item) => item.id === novelId);
        if (!novel) throw new Error('小说不存在。');
        const scope = filingScope(novel, worldId);
        const refreshKey = `${novelId}:${scope.worldId ?? ''}`;
        return reuseNovelRequest(novelId, `filing:${refreshKey}`, async (signal) => {
          try {
            let batch = scope;
            let needsAnotherBatch: boolean;
            do {
              const turns = batch.filing.recentTurns;
              let detected: import('@/services/novel-create-ai').SupportingCharacterCandidate[] = [];
              if (turns.length) {
                const state = get();
                const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'character' });
                const { identifySupportingCharacterCandidates } = await import('@/services/novel-create-ai');
                detected = await identifySupportingCharacterCandidates({
                  apiSettings,
                  signal,
                  novelCreateMaxTokens: state.generationSettings.novelCreateMaxTokens,
                  existingCast: batch.cast,
                  sourceSections: turns.map((turn) => ({ label: `第${turn.round}轮`, content: turn.text })),
                  onUsage: (usage) => get().recordNovelContinuationUsage(novelId, 'create-supporting-candidates', usage.completionTokens),
                });
              }
              needsAnotherBatch = false;
              set((state) => ({ novels: state.novels.map((item) => {
                if (item.id !== novelId) return item;
                const latest = filingScope(item, scope.worldId);
                let filing = discoverKnownFilingCandidates(item, latest.filing, scope.worldId);
                for (const candidate of detected) {
                  if (latest.cast.some((person) => [person.name, ...(person.aliases ?? [])].some((name) => name.trim().toLocaleLowerCase() === candidate.name.trim().toLocaleLowerCase()))) continue;
                  // A new recommendation must be backed by a verbatim passage from a successful turn.
                  const turn = [...turns].reverse().find((entry) => latest.filing.recentTurns.some((current) => current.id === entry.id && current.text === entry.text)
                    && entry.text.includes(candidate.name) && candidate.evidence.some((quote) => quote.trim() && entry.text.includes(quote.trim())));
                  if (!turn) continue;
                  const evidence = candidate.evidence.filter((quote) => quote.trim() && turn.text.includes(quote.trim())).join('\n');
                  filing = upsertCharacterFilingCandidate(filing, { name: candidate.name, kind: 'analysis-character', evidence, sourceTurnId: turn.id, observedRound: turn.round }, filing.round);
                }
                const rewritten = turns.some((turn) => latest.filing.recentTurns.some((current) => current.id === turn.id && current.text !== turn.text));
                const lastRefreshRound = rewritten ? latest.filing.lastRefreshRound : Math.max(latest.filing.lastRefreshRound, batch.filing.round);
                filing = { ...filing, lastRefreshRound, refreshError: undefined };
                // Catch up when a long request spans another refresh boundary, or
                // its source text was regenerated while the request was running.
                needsAnotherBatch = rewritten || Math.floor(filing.round / 10) > Math.floor(lastRefreshRound / 10);
                batch = { ...latest, filing };
                return updateCharacterScope(item, { characterFiling: filing });
              }) }));
            } while (needsAnotherBatch);
          } catch (error) {
            const message = error instanceof Error ? error.message : '待建档角色刷新失败。';
            set((state) => ({ novels: state.novels.map((item) => {
              if (item.id !== novelId) return item;
              const latest = filingScope(item, scope.worldId);
              return updateCharacterScope(item, { characterFiling: { ...latest.filing, refreshError: message } });
            }) }));
            throw error;
          }
        });
      },
dismissNovelCharacterCandidate: (novelId, candidateId) =>
        set((state) => ({ novels: state.novels.map((novel) => novel.id !== novelId ? novel : updateCharacterScope(novel, { characterFiling: dismissCharacterFilingCandidate(filingScope(novel).filing, candidateId) })) })),
acceptNovelCharacterCandidate: (novelId, candidateId) =>
        set((state) => ({ novels: state.novels.map((novel) => novel.id !== novelId ? novel : updateCharacterScope(novel, { characterFiling: acceptCharacterFilingCandidate(filingScope(novel).filing, candidateId) })) })),
updateNovelCharacterDossiers: (novelId, dossiers) =>
        set((state) => {
          const timestamp = new Date().toISOString();

          return {
            novels: state.novels.map((novel) =>
              novel.id === novelId
                ? normalizeNovel({
                    ...novel,
                    characterDossiers: dossiers.map((item) => ({ ...item, stale: false })),
                    updatedAt: timestamp,
                  })
                : novel,
            ),
          };
        }),
updateNovelLoreEntries: (novelId, update) => {
        const before = get().novels.find(item => item.id === novelId);
        const current = before ? ensureNovelLoreEntries(before) : [];
        const entries = typeof update === 'function' ? update(current) : update;
        set((state) => ({
          novels: state.novels.map((novel) => novel.id !== novelId ? novel : normalizeNovel({
            ...novel, loreEntries: entries,
            loreMaps: retainLoreMapEntries(novel.loreMaps ?? [], new Set(entries.map(entry => entry.id))),
            updatedAt: nowIso(),
          })),
        }));
        const changed = entries.filter(entry => {
          const previous = current.find(item => item.id === entry.id);
          return !previous || buildLoreSummarySourceHash(previous) !== buildLoreSummarySourceHash(entry);
        });
        if (!changed.length) return;
        const saveSummary = (entry: import('@/types/tavern').NovelLoreEntry) => {
          // Re-enter the durable command boundary. A summary-only change has the
          // same source hash, so it cannot schedule another model request.
          get().updateNovelLoreEntries(novelId, latest => latest.map(item => item.id === entry.id ? entry : item));
        };
        try {
          const state = get();
          const settings = resolveApiSettings(state.providers, state.generationSettings, { task: 'world', purpose: 'utility' });
          queueLoreSummaryRepair({ novelId, entries: changed, apiSettings: settings,
            getLatest: id => get().novels.find(item => item.id === novelId)?.loreEntries?.find(item => item.id === id),
            save: saveSummary,
            onUsage: tokens => get().recordNovelContinuationUsage(novelId, 'repair-lore-summary', tokens),
          });
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause);
          for (const entry of changed.filter(entry => entry.content.length > 200)) {
            saveSummary({ ...entry, summaryError: message });
          }
        }
      },
updateNovelLoreCollections: (novelId, collections) =>
        set((state) => {
          const timestamp = new Date().toISOString();

          return {
            novels: state.novels.map((novel) =>
              novel.id === novelId
                ? normalizeNovel({
                    ...novel,
                    loreCollections: ensureNovelLoreCollections(collections),
                    updatedAt: timestamp,
                  })
                : novel,
            ),
          };
        }),
updateNovelCastCharacters: (novelId, cast, options) =>
        set((state) => {
          const timestamp = new Date().toISOString();
          const nextCastInput = Array.isArray(cast)
            ? cast
                .map((character) => detachCharacterBiographies(character).character)
            : [];

          return {
            novels: state.novels.map((novel) => {
              if (novel.id !== novelId) {
                return novel;
              }

              const nextDossiers = syncDossiersWithCast(
                nextCastInput,
                novel.characterDossiers ?? [],
                { refreshContentFromCast: options?.refreshContentFromCast !== false },
              );
              const updated = normalizeNovel({
                ...novel,
                cast: nextCastInput,
                ...mirrorProtagonistToPlayerFields(nextCastInput),
                characterDossiers: nextDossiers,
                relationGraphs: [],
                updatedAt: timestamp,
              });
              return updateCharacterScope(updated, { characterFiling: discoverKnownFilingCandidates(updated, filingScope(updated).filing) });
            }),
          };
        }),
inferNovelCharacterRelations: async (novelId) => {
        const lockOwner = acquireNovelWriteLock(novelId, 'inferNovelCharacterRelations');
        if (!lockOwner) throw new Error('当前作品已有任务进行中，请稍后再试。');
        try {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);
        if (!novel) {
          throw new Error('小说不存在。');
        }

        const cast = novel.cast ?? [];
        if (cast.filter((character) => character.name.trim()).length < 2) {
          throw new Error('至少需要两名已命名角色，才能整理人物关系。');
        }

        const result = await inferNovelCastRelations({
            signal: lockOwner.signal,
          apiSettings: resolveNovelAgentApiSettings(
            state.providers,
            state.generationSettings,
            'character',
          ),
          novel: {
            name: novel.name,
            worldName: novel.worldName,
            worldEra: novel.worldEra,
            worldConflict: novel.worldConflict,
            worldTone: novel.worldTone,
            mainPlot: novel.mainPlot,
            shortIntro: novel.shortIntro,
            detailedIntro: novel.detailedIntro,
            foundationPrompt: novel.foundationPrompt,
            initialStoryState: novel.initialStoryState,
            gameRules: novel.gameRules,
            cast,
          },
        });
        const applied = applyNovelRelationInference(cast, result.relations);
        if (result.tokens > 0) {
          get().recordNovelContinuationUsage(
            novelId,
            'character-agent',
            result.tokens,
          );
        }
        get().updateNovelCastCharacters(novelId, applied.cast);
        return applied.report;
      
        } finally { releaseNovelWriteLock(novelId, lockOwner); }
      },
deleteNovelKnowledgeCharacter: (novelId, dossierId) => {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);
        if (!novel) {
          return false;
        }

        const dossiers = ensureNovelDossiers(novel);
        const target = dossiers.find((item) => item.id === dossierId);
        if (!target) {
          return false;
        }

        const targetNameKey = target.name.trim().toLowerCase();
        const linkedCast = (Array.isArray(novel.cast) ? novel.cast : []).find(
          (item) =>
            (target.castId && item.id === target.castId) ||
            (targetNameKey && item.name.trim().toLowerCase() === targetNameKey),
        );
        const removedSubject = {
          id: target.castId?.trim() || linkedCast?.id || '',
          name: (target.name.trim() || linkedCast?.name || '').trim(),
        };

        let nextCast = (Array.isArray(novel.cast) ? novel.cast : []).filter((item) => {
          if (target.castId && item.id === target.castId) {
            return false;
          }
          if (targetNameKey && item.name.trim().toLowerCase() === targetNameKey) {
            return false;
          }
          return true;
        });
        nextCast = stripCastRelationsToSubject(nextCast, removedSubject);

        // Drop the target (and any duplicates sharing castId / name) before re-sync.
        const remainingDossiers = dossiers.filter((item) => {
          if (item.id === target.id) {
            return false;
          }
          if (target.castId && item.castId === target.castId) {
            return false;
          }
          if (targetNameKey && item.name.trim().toLowerCase() === targetNameKey) {
            return false;
          }
          return true;
        });

        const nextDossiers = syncDossiersWithCast(nextCast, remainingDossiers, {
          refreshContentFromCast: false,
        }).filter((item) => {
          if (item.id === target.id) {
            return false;
          }
          if (target.castId && item.castId === target.castId) {
            return false;
          }
          if (targetNameKey && item.name.trim().toLowerCase() === targetNameKey) {
            return false;
          }
          return true;
        });

        const removedCharacterId = target.castId?.trim() || linkedCast?.id || '';
        const removedNameKey = removedSubject.name.trim().toLocaleLowerCase();
        const timestamp = new Date().toISOString();
        set((current) => {
          const meta = current.novelConversationMeta[novelId];
          const nextMeta = meta
            ? {
                ...normalizeNovelConversation(meta),
                recentSceneDossierIds: (meta.recentSceneDossierIds ?? []).filter(
                  (id) => id !== target.id,
                ),
                updatedAt: timestamp,
              }
            : meta;

          return {
            novels: current.novels.map((item) =>
              item.id === novelId
                ? normalizeNovel({
                    ...item,
                    cast: nextCast,
                    characterDossiers: nextDossiers,
                    characterWorkspace: item.characterWorkspace
                      ? {
                          ...item.characterWorkspace,
                          tagsByCharacterId: Object.fromEntries(
                            Object.entries(item.characterWorkspace.tagsByCharacterId)
                              .filter(([characterId]) => characterId !== removedCharacterId),
                          ),
                          arcs: item.characterWorkspace.arcs.filter(
                            (arc) => arc.characterId !== removedCharacterId,
                          ),
                        }
                      : undefined,
                    novelStoryAnalysis: item.novelStoryAnalysis
                      ? {
                          ...item.novelStoryAnalysis,
                          characterStates: item.novelStoryAnalysis.characterStates.filter(
                            (state) => state.characterId !== removedCharacterId,
                          ),
                          relationships: item.novelStoryAnalysis.relationships.filter((relation) =>
                            relation.fromCharacter.trim().toLocaleLowerCase() !== removedNameKey
                            && relation.toCharacter.trim().toLocaleLowerCase() !== removedNameKey,
                          ),
                        }
                      : undefined,
                    relationGraphs: [],
                    updatedAt: timestamp,
                  })
                : item,
            ),
            novelConversationMeta: nextMeta
              ? {
                  ...current.novelConversationMeta,
                  [novelId]: nextMeta,
                }
              : current.novelConversationMeta,
          };
        });

        const updated = get().novels.find((item) => item.id === novelId);
        if (removedCharacterId) {
          void commitNovelCommand(novelId,
            () => deleteCharacterBiographyCollection({ novelId, characterId: removedCharacterId }),
            undefined, undefined, JSON.stringify(['delete-biography', novelId, removedCharacterId]),
          ).catch(() => undefined);
        }
        if (updated) {
          
        }

        get().syncActiveNovelSlot(novelId);
        return true;
      }
  };
}
