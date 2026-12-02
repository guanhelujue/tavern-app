import { computeStoryFingerprint } from '@/constants/novel-story-state';
import { resolveApiSettings } from '@/store/novel-normalization';
import {
getFinalChapters
} from '@/services/novel-continuation-pipeline';
import { generateForecastRoutes } from '@/services/novel-forecast';
import type { TavernActions,TavernStore } from '@/store/tavern-types';
import type {
NovelContinuationPlan
} from '@/types/tavern';

type Context = { get: () => TavernStore; set: import('zustand').StoreApi<TavernStore>['setState'] } & Pick<typeof import('@/store/tavern-store'), 'acquireNovelWriteLock' | 'releaseNovelWriteLock' | 'loadFinalChapterWindow' | 'buildStoreCompletion' | 'nowIso' | 'makeId'>;
export function createForecastsActions(context: Context): Pick<TavernActions, 'createNovelForecast' | 'selectNovelForecastRoute'> {
  const { get, set, acquireNovelWriteLock, releaseNovelWriteLock, loadFinalChapterWindow, buildStoreCompletion, nowIso, makeId } = context;
  return {
createNovelForecast: async (novelId, options) => {
        const state = get();
        const novel = state.novels.find((item) => item.id === novelId);

        if (!novel) {
          throw new Error('小说不存在。');
        }

        const apiSettings = resolveApiSettings(state.providers, state.generationSettings, {
          purpose: 'utility', task: 'outline',
        });


        const lockOwner = acquireNovelWriteLock(novelId, 'forecast');
        if (!lockOwner) {
          // 若已有推演任务正在后台运行，返回空 id（调用方忽略），避免切页回来后误报「失败」。
          const alreadyRunning = get()
            .novels.find((item) => item.id === novelId)
            ?.novelGenerationJobs?.some((job) => job.kind === 'forecast' && job.status === 'running');
          if (alreadyRunning) {
            return '';
          }
          throw new Error('该小说正在执行其他状态任务，请稍后再试。');
        }

        const completion = buildStoreCompletion(apiSettings, undefined, lockOwner.signal);
        const jobId = makeId('job-forecast');
        const startedAt = nowIso();

        get().upsertNovelGenerationJob(novelId, {
          jobId,
          kind: 'forecast',
          mode: options.mode,
          status: 'running',
          progress: 0,
          currentStep: '读取正史与用户要求',
          startedAt,
          updatedAt: startedAt,
        });

        try {
          const finals = getFinalChapters(novel);
          if (!finals.length) throw new Error('小说还没有定稿章节，无法推演路线。');
          const divergenceChapter = options.divergenceChapter || finals[finals.length - 1].index;
          if (!finals.some((chapter) => chapter.index === divergenceChapter)) {
            throw new Error('所选分歧点必须是已定稿的章节。');
          }
          const window = finals.filter((chapter) => chapter.index <= divergenceChapter).slice(-3);
          const { source, chapters: recentChapters } = await loadFinalChapterWindow(novelId, window);
          const analysis = source.novelStoryAnalysis ?? null;
          const forecasts = await generateForecastRoutes({
            novelName: source.name,
            gameRules: source.gameRules,
            mode: options.mode,
            divergenceChapter,
            stateVersion: analysis?.stateVersion ?? 0,
            fingerprint: computeStoryFingerprint(recentChapters),
            analysis,
            recentChapters,
            userGuide: options.userGuide,
            completion,
          });
          const forecast = forecasts[0];

          const timestamp = nowIso();
          set((s) => ({
            novels: s.novels.map((item) =>
              item.id === novelId
                ? {
                    ...item,
                    novelForecasts: [forecast, ...(item.novelForecasts ?? [])].slice(0, 20),
                    updatedAt: timestamp,
                  }
                : item,
            ),
          }));

          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'forecast',
            mode: options.mode,
            status: 'completed',
            progress: 1,
            currentStep: '路线推演完成',
            completedAt: nowIso(),
            updatedAt: nowIso(),
          });

          return forecast.forecastId;
        } catch (error) {
          const message = error instanceof Error ? error.message : '路线推演失败';
          get().upsertNovelGenerationJob(novelId, {
            jobId,
            kind: 'forecast',
            mode: options.mode,
            status: 'failed',
            lastError: message,
            updatedAt: nowIso(),
          });
          throw error;
        } finally {
          releaseNovelWriteLock(novelId, lockOwner);
        }
      },
selectNovelForecastRoute: (novelId, forecastId, routeId) => {
        const timestamp = nowIso();
        set((s) => {
          const novel = s.novels.find((item) => item.id === novelId);
          const forecast = novel?.novelForecasts?.find((item) => item.forecastId === forecastId);
          if (!forecast) {
            return s;
          }
          const plan: NovelContinuationPlan = {
            planId: makeId('plan'),
            forecastId,
            routeId,
            mode: forecast.mode,
            stateVersion: forecast.stateVersion,
            status: 'active',
            createdAt: timestamp,
          };
          return {
            novels: s.novels.map((item) =>
              item.id === novelId
                ? {
                    ...item,
                    novelContinuationPlans: [plan, ...(item.novelContinuationPlans ?? [])].slice(0, 20),
                    updatedAt: timestamp,
                  }
                : item,
            ),
          };
        });
      }
  };
}
