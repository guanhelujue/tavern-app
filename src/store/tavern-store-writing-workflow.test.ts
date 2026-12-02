import 'fake-indexeddb/auto';
import { waitForNovelCommands } from '@/application/novel-command';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Novel, NovelChapter } from '@/types/tavern';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import type { requestCompletionWithUsage } from '@/services/llm';

const llmState = vi.hoisted(() => ({
  proseCalls: 0,
  failProseOnce: false,
  replies: ['第一轮正文', '第二轮正文', '第三轮正文'],
  stateReply: undefined as (() => string) | undefined,
  messages: [] as { purpose?: string; content: string; system: string }[],
}));

(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) } }));
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (v: Record<string, unknown>) => v.web ?? v.default }, AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) }, InteractionManager: { runAfterInteractions: (task: () => void) => task() }, NativeModules: {}, Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() }, Dimensions: { get: vi.fn(() => ({ width: 1200, height: 800 })) }, StyleSheet: { create: (v: unknown) => v } }));
vi.mock('expo-secure-store', () => ({ getItemAsync: vi.fn(async () => null), setItemAsync: vi.fn(), deleteItemAsync: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn(async () => false), shareAsync: vi.fn() }));
vi.mock('expo-file-system/legacy', () => ({ EncodingType: { UTF8: 'utf8' }, cacheDirectory: null, documentDirectory: null }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn(), MediaTypeOptions: {} }));
vi.mock('expo-media-library', () => ({ Asset: {}, requestPermissionsAsync: vi.fn() }));
vi.mock('@/db/migration-coordinator', () => ({ runMigrationCoordinator: vi.fn(async () => ({ status: 'web-fallback' })) }));
vi.mock('expo-sqlite', () => ({ openDatabaseSync: vi.fn(), openDatabaseAsync: vi.fn() }));
vi.mock('@/services/llm', async () => {
  const actual = await vi.importActual<typeof import('@/services/llm')>('@/services/llm');
  return {
    ...actual,
    requestCompletionWithUsage: vi.fn(async ({ onDelta, purpose, messages }: Parameters<typeof requestCompletionWithUsage>[0]) => {
      const user = messages?.find((message) => message.role === 'user')?.content ?? '';
      llmState.messages.push({ purpose, content: user, system: messages?.find(message => message.role === 'system')?.content ?? '' });
      if (purpose === 'outline') {
        const volume = { title: '查验', chapters: [{ index: 9, title: '署名', goal: '找船长确认签字' }] };
        return { content: JSON.stringify({ summary: '查明真相', volumes: [volume] }), promptTokens: 8, completionTokens: 8 };
      }
      if (purpose === 'story-forecast') {
        const route = { title: '查验船单', premise: '船单有误', beats: [{ chapter: 1, summary: '核对署名' }],
          characterDecisions: [], hookAdvance: [], projectedChanges: { characters: [], relationships: [], world: [] },
          risks: [], intentScore: 85, intentRationale: '符合作者要求' };
        return { content: JSON.stringify({ routes: [route] }), modelId: 'fixture-model', promptTokens: 8, completionTokens: 8 };
      }
      if (purpose === 'fact-check') {
        return { content: JSON.stringify({ issues: [], foreshadowings: [{ keyword: '临时线索', description: '只在草稿出现', planted: true }] }), modelId: 'fixture-model', promptTokens: 8, completionTokens: 8, finishReason: 'stop' };
      }
      if (purpose === 'story-state-delta' && llmState.stateReply) {
        return { content: llmState.stateReply(), modelId: 'fixture-model', promptTokens: 8, completionTokens: 8, finishReason: 'stop' };
      }
      if (purpose !== 'rewrite-write') throw new Error(`写草稿时发起了额外请求 ${purpose}`);
      llmState.proseCalls += 1;
      const content = llmState.replies[llmState.proseCalls - 1] ?? `第${llmState.proseCalls}轮正文`;
      onDelta?.(content);
      if (llmState.failProseOnce) {
        llmState.failProseOnce = false;
        throw new Error('模拟正文请求失败');
      }
      return { content, modelId: 'fixture-model', promptTokens: 8, completionTokens: 8, finishReason: 'stop' };
    }),
  };
});

const settings = { targetWords: 1800, lookbackChapters: 3, maxContextChars: 12000, autoAudit: false, autoForeshadowingTrack: true, useAntiAiRules: true, useOutline: true };

function novel(overrides: Partial<Novel> = {}): Novel {
  return {
    id: 'workflow-test', name: '测试', shortIntro: '', detailedIntro: '', systemPrompt: '小说主提示', writingStyle: '',
    shortTermMemoryPrompt: '', midTermMemoryPrompt: '', longTermMemoryPrompt: '', playerName: '作者', playerPersona: '',
    playerMotive: '', playerProfession: '', playerAge: '', playerGender: '', playerHeight: '', playerWeight: '', playerAppearance: '',
    playerPersonality: '', playerSpeechStyle: '', playerBackground: '', playerHabits: '', playerStrengths: '', playerWeaknesses: '',
    playerSecrets: '', worldName: '', worldEra: '', worldConflict: '', worldTone: '', mainPlot: '', initialStoryState: '', gameRules: '',
    autoSuggestRoutes: false, relationGraphEnabled: true, characterCardAppearanceId: '', cast: [], characterDossiers: [], loreEntries: [],
    relationGraphs: [], openingMessage: '', defaultModelId: '', chapters: [], novelGenerationJobs: [], continuationSettings: settings,
    outline: { summary: '本章推进主线', volumes: [{ id: 'volume-1', title: '第一卷', synopsis: '逐步推进', chapters: [{ index: 8, title: '港口', goal: '调查港口', endingHook: '发现线索', targetWords: 6000 }] }] },
    ...overrides,
  } as Novel;
}

async function storeFor(item: Novel) {
  const { useTavernStore } = await import('./tavern-store');
  await vi.waitFor(() => expect(['pending', 'migrating']).not.toContain(useTavernStore.getState().databaseMode));
  await waitForNovelCommands();
  const provider = { ...useTavernStore.getState().providers.deepseek, apiKey: 'fixture-key', selectedModel: 'fixture-model', isActive: true };
  useTavernStore.setState({ providers: { deepseek: provider }, novels: [item], generationSettings: { ...useTavernStore.getState().generationSettings, taskModelBindings: {} } });
  return useTavernStore;
}

describe('手动多轮章节写作', () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    llmState.proseCalls = 0;
    llmState.failProseOnce = false;
    llmState.replies = ['第一轮正文', '第二轮正文', '第三轮正文'];
    llmState.messages = [];
    llmState.stateReply = undefined;
  });

  it('does not publish a new novels array when rehydration has no interrupted jobs', async () => {
    const store = await storeFor(novel());
    const options = (await import('./tavern-store')).legacyWorkspaceFormat;
    const onRehydrate = options.onRehydrateStorage?.(store.getState());
    if (!onRehydrate) throw new Error('missing rehydrate callback');
    const setState = vi.spyOn(store, 'setState');
    const current = store.getState();
    const state = {
      ...current,
      novels: current.novels.map((novel) => ({
        ...novel,
        novelGenerationJobs: (novel.novelGenerationJobs ?? []).filter((job) => job.status !== 'running'),
      })),
      hydrateProviderSecrets: vi.fn(async () => undefined),
      setHasHydrated: vi.fn(),
      retryDatabaseMigration: vi.fn(async () => undefined),
    } as typeof current;
    onRehydrate(state);
    await Promise.resolve();
    expect(setState).not.toHaveBeenCalled();
    expect(store.getState().novels).toBe(current.novels);
    setState.mockRestore();
  });

  it('pauses interrupted jobs during rehydration and publishes the changed array', async () => {
    const store = await storeFor(novel());
    const options = (await import('./tavern-store')).legacyWorkspaceFormat;
    const onRehydrate = options.onRehydrateStorage?.(store.getState());
    if (!onRehydrate) throw new Error('missing rehydrate callback');
    const setState = vi.spyOn(store, 'setState');
    const current = store.getState();
    const runningNovel = {
      ...current.novels[0],
      novelGenerationJobs: [{
        jobId: 'rehydrate-running', kind: 'write' as const, mode: 'continue' as const,
        status: 'running' as const, progress: 0.4, currentStep: '写作', startedAt: '', updatedAt: '',
      }],
    };
    const state = {
      ...current,
      novels: [runningNovel],
      hydrateProviderSecrets: vi.fn(async () => undefined),
      setHasHydrated: vi.fn(),
      retryDatabaseMigration: vi.fn(async () => undefined),
    } as typeof current;
    onRehydrate(state);
    await Promise.resolve();
    expect(setState).toHaveBeenCalledWith(expect.objectContaining({
      novels: [expect.objectContaining({
        novelGenerationJobs: [expect.objectContaining({ status: 'paused' })],
      })],
    }));
    expect(store.getState().novels).not.toBe(current.novels);
    setState.mockRestore();
  });

  it('publishes a branch confirmation only after web storage succeeds', async () => {
    const draft: NovelChapter = {
      id: 'web-branch-draft', index: 1, title: '分支草稿', content: '分支正文',
      summary: '', goal: '', status: 'draft', contentStatus: 'loaded', createdAt: '', updatedAt: '',
    };
    const item = novel({ chapters: [draft], novelBranches: [{
      branchId: 'web-branch', kind: 'alternate', divergenceChapter: 0, stateVersion: 0,
      status: 'active', title: '分支', summary: '', chapters: [], createdAt: '', updatedAt: '',
    }] });
    const store = await storeFor(item);
    const { flushPendingNovelPersistence } = await import('@/services/novel-persistence-gate');
    await flushPendingNovelPersistence();
    const repository = await import('@/services/web-novel-repository');
    const save = vi.spyOn(repository, 'commitWorkspacePatch').mockRejectedValueOnce(new Error('storage full'));
    await expect(store.getState().confirmBranchChapter(item.id, 'web-branch', draft.id)).rejects.toThrow('storage full');
    expect(store.getState().novels[0]).toBe(item);
    save.mockRestore();

    await store.getState().confirmBranchChapter(item.id, 'web-branch', draft.id);
    expect(store.getState().novels[0].chapters).toEqual([]);
    expect(store.getState().novels[0].novelBranches?.[0].chapters).toEqual([
      expect.objectContaining({ id: draft.id, status: 'final', content: draft.content }),
    ]);
    await flushPendingNovelPersistence();
  });

  it('续写要求留空时只带入本章末场命中的可用设定', async () => {
    const chapter: NovelChapter = { id: 'draft', index: 4, status: 'draft', title: '夜行', goal: '', summary: '',
      content: '他走过寒江城的北门。', createdAt: '', updatedAt: '' };
    const place = { id: 'city', type: 'location' as const, name: '寒江城', aliases: [], content: '守卫夜间以三声更鼓换班。', enabled: true, updatedAt: '' };
    const future = { ...place, id: 'future', name: '北门', content: '城门于十年后沉入江底。',
      provenance: { kind: 'story-analysis', sourceChapter: 6, sourceFactId: 'sink' } };
    const item = novel({ chapters: [chapter], loreEntries: [place, future] });
    const store = await storeFor(item);
    await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 4, finishChapter: true });
    const prompt = llmState.messages.filter(message => message.purpose === 'rewrite-write').map(message => message.system).join('\n');
    expect(prompt).toContain(place.content);
    expect(prompt).not.toContain(future.content);
  });

  it('恢复旧书时终止挂起的全书扫描，保留历史资料与已完成任务', async () => {
    const analysis = createEmptyStoryAnalysis();
    analysis.chapterSummaries.push({ chapter: 8, title: '旧记录', events: '登上栈桥', stateChanges: '', hookActivity: '', mood: '' });
    const job = { jobId: 'old-scan', kind: 'analyze' as const, mode: 'continue' as const, progress: 0.3,
      currentStep: '扫描', startedAt: '', updatedAt: '' };
    const item = novel({ novelStoryAnalysis: analysis, novelGenerationJobs: [
      { ...job, status: 'paused' }, { ...job, jobId: 'finished-scan', status: 'completed' },
    ] });
    const store = await storeFor(item);
    const restored = (await import('./tavern-store')).legacyWorkspaceFormat.merge!({ novelSessionLayout: 'workbench', novels: [item] }, store.getState());
    expect(restored.novels[0].novelStoryAnalysis?.chapterSummaries).toEqual(analysis.chapterSummaries);
    expect(restored.novels[0].novelGenerationJobs?.map((entry) => entry.status)).toEqual(['cancelled', 'completed']);
    expect(llmState.messages).toHaveLength(0);
  });

  it('推演只加载分歧点及之前最近三章，缺失正文或分歧章不能发请求', async () => {
    const chapters: NovelChapter[] = [1, 2, 4, 8, 11].map((index) => ({
      id: String(index), index, title: `章节${index}`, content: `来源[${index}]`, goal: '', summary: '',
      status: 'final', contentStatus: 'unloaded', createdAt: '', updatedAt: '',
    }));
    const item = novel({ chapters });
    const store = await storeFor(item);
    const forecast = (divergenceChapter: number) => store.getState().createNovelForecast(item.id, {
      mode: 'continue', divergenceChapter, userGuide: { endingPreference: '', mustKeep: '保留船单', mustAvoid: '', targetLength: '' },
    });
    await expect(forecast(7)).rejects.toThrow('分歧点');
    expect(llmState.messages).toHaveLength(0);
    await forecast(8);
    const message = llmState.messages[0];
    expect(message.purpose).toBe('story-forecast');
    for (const index of [2, 4, 8]) expect(message.content).toContain(`来源[${index}]`);
    for (const index of [1, 11]) expect(message.content).not.toContain(`来源[${index}]`);
    expect(message.content).toContain('保留船单');
    expect(store.getState().novels[0].chapters?.map((c) => c.contentStatus)).toEqual(['unloaded', 'loaded', 'loaded', 'loaded', 'unloaded']);
    await forecast(0);
    expect(store.getState().novels[0].novelForecasts?.[0].divergenceChapter).toBe(11);
    store.setState({ novels: [novel({ chapters: [{ ...chapters[0], content: '   ' }] })] });
    await expect(forecast(1)).rejects.toThrow('第1章');
    expect(llmState.messages).toHaveLength(2);
  });

  it('选中候选仅保存计划，主动生成章纲才携带路线和作者约束', async () => {
    const item = novel({ chapters: [{ id: 'c2', index: 2, title: '港口', content: '登上栈桥', goal: '', summary: '',
      status: 'final', createdAt: '', updatedAt: '' }] });
    const store = await storeFor(item);
    const forecastId = await store.getState().createNovelForecast(item.id, { mode: 'continue', divergenceChapter: 2,
      userGuide: { endingPreference: '', targetLength: '', mustKeep: '保留港口旧名', mustAvoid: '船长不能失踪' } });
    const route = store.getState().novels[0].novelForecasts![0].routes[0];
    store.getState().selectNovelForecastRoute(item.id, forecastId, route.routeId);
    expect(llmState.messages.map((m) => m.purpose)).toEqual(['story-forecast']);
    await store.getState().generateNovelOutlineForPlan(item.id, store.getState().novels[0].novelContinuationPlans![0].planId);
    expect(llmState.messages.map((m) => m.purpose)).toEqual(['story-forecast', 'outline']);
    for (const marker of ['查验船单', '核对署名', '保留港口旧名', '船长不能失踪', '第 9 章开始规划']) {
      expect(llmState.messages[1].content).toContain(marker);
    }
    expect(store.getState().novels[0].outline).toEqual(item.outline);
    expect(store.getState().novels[0].chapters?.[0].content).toBe('登上栈桥');
  });

  it('路线计划引用的候选已丢失时停止生成大纲', async () => {
    const item = novel({ novelContinuationPlans: [{ planId: 'plan', routeId: 'gone', forecastId: 'old',
      mode: 'continue', stateVersion: 0, status: 'active', createdAt: '' }] });
    const store = await storeFor(item);
    await expect(store.getState().generateNovelOutlineForPlan(item.id, 'plan')).rejects.toThrow('路线已失效');
    expect(llmState.messages).toHaveLength(0);
  });

  it('一次点击只追加一轮，并保留同一章草稿', async () => {
    const item = novel();
    const store = await storeFor(item);
    const chapterId = await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800, userInstruction: '从港口入口开始' });
    const chapter = store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId);
    expect(llmState.proseCalls).toBe(1);
    expect(chapter?.index).toBe(8);
    expect(chapter?.content).toBe('第一轮正文');
    expect(chapter?.status).toBe('draft');
    expect(store.getState().novels[0]?.chapters?.some((entry) => entry.index === 9)).toBe(false);
  });

  it('下一轮继续追加到同一个章节，而不是新建下一章', async () => {
    const item = novel();
    const store = await storeFor(item);
    const chapterId = await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800 });
    const secondId = await store.getState().rewriteNovelNextChapter(item.id, { targetWords: 1800, userInstruction: '继续写船长交涉' });
    const chapter = store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId);
    expect(secondId).toBe(chapterId);
    expect(llmState.proseCalls).toBe(2);
    expect(chapter?.content).toBe('第一轮正文\n\n第二轮正文');
    expect(llmState.messages.at(-1)?.content).toContain('继续写船长交涉');
  });

  it('尊重作者在草稿中的手动编辑，再追加新一轮', async () => {
    const item = novel();
    const store = await storeFor(item);
    const chapterId = await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800 });
    expect(chapterId).toBeTruthy();
    store.getState().updateNovelChapter(item.id, chapterId!, { content: '作者改过的正文', goal: '作者调整本章：先写船长谈判，暂不离港' });
    await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800 });
    expect(store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId)?.content).toBe('作者改过的正文\n\n第二轮正文');
    expect(llmState.messages.filter((message) => message.purpose === 'rewrite-write').at(-1)?.content).toContain('作者调整本章：先写船长谈判，暂不离港');
  });

  it('勾选本轮收尾时旧的零字数参数仍使用默认字数参考', async () => {
    const item = novel();
    const store = await storeFor(item);
    await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 0, finishChapter: true });
    expect(llmState.messages[0].content).toContain('本轮写到章末');
    expect(llmState.messages[0].content).toContain('本轮新增正文约 1800 字');
  });

  it('一次写完仍是草稿，只在用户定稿时整理记忆', async () => {
    const item = novel();
    const store = await storeFor(item);
    await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 5000, finishChapter: true });
    expect(llmState.messages.map(call => call.purpose)).toEqual(['rewrite-write']);
    expect(llmState.messages[0].content).toContain('5000');
    expect(llmState.messages[0].content).toContain('章末');
    const saved = store.getState().novels[0];
    expect(saved.chapters?.[0].status).toBe('draft');
    expect(saved.novelStoryAnalysis).toBe(item.novelStoryAnalysis);
    expect(saved.novelGenerationJobs?.[0]?.writingProgress).toBeUndefined();
  });

  it('整章目标与单轮目标分离，重开草稿优先读取既有写作任务', async () => {
    const chapter: NovelChapter = { id: 'eight-draft', index: 8, title: '港口', summary: '', goal: '',
      targetWords: 5000, content: '', status: 'draft', createdAt: '', updatedAt: '' };
    const item = novel({ chapters: [chapter] });
    const store = await storeFor(item);
    const chapterId = await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 12000 });
    const saved = store.getState().novels[0];
    const savedChapter = saved.chapters?.find((entry) => entry.id === chapterId);
    const job = saved.novelGenerationJobs?.find((entry) => entry.chapterId === chapterId && entry.kind === 'write');
    expect(savedChapter?.targetWords).toBe(5000);
    expect(job?.targetWords).toBe(12000);
  });

  it('手动审查草稿可以保存审查结果，不能把临时线索写入全书伏笔', async () => {
    const item = novel({ chapters: [{ id: 'eight', index: 8, title: '港口', summary: '', goal: '', content: '临时线索落在木箱里。', status: 'draft', createdAt: '', updatedAt: '' }], foreshadowings: [] });
    const store = await storeFor(item);
    await store.getState().auditNovelChapter(item.id, 'eight');
    expect(llmState.messages.map(call => call.purpose)).toEqual(['fact-check']);
    expect(store.getState().novels[0].foreshadowings).toEqual([]);
    expect(store.getState().novels[0].novelStoryAnalysis).toBeUndefined();
  });

  it.each(['成功', '本章被手改', '缺少事实摘要'] as const)('定稿时按作者最后确认的全文整理：%s', async (scenario) => {
    const chapter: NovelChapter = { id: 'eight', index: 8, title: '港口', goal: '', summary: '', status: 'draft',
      content: '第一轮登岸。\n\n作者改过的第二轮查验船单。', createdAt: '', updatedAt: '' };
    const other = { ...chapter, id: 'another', index: 9, content: '另一章草稿' };
    const item = novel({ chapters: [chapter, other] });
    const store = await storeFor(item);
    llmState.stateReply = () => {
      store.getState().updateNovelChapter(item.id, scenario === '本章被手改' ? chapter.id : other.id, { content: '在整理期间手动改过' });
      return JSON.stringify({
        summaries: [{ chapter: 1, title: '港口', events: scenario === '缺少事实摘要' ? '' : '登岸查验船单', stateChanges: '', hookActivity: '', mood: '阴沉' }],
        worldFacts: [], characters: [], characterStates: [], relationships: [], timeline: [], plotThreads: [], hooks: [],
        styleProfile: { pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '' },
      });
    };
    const confirm = store.getState().confirmNovelChapter(item.id, chapter.id);
    if (scenario === '成功') {
      await expect(confirm).resolves.toMatchObject({ committed: true });
      const saved = store.getState().novels[0];
      expect(saved.chapters?.map(entry => entry.status)).toEqual(['final', 'draft']);
      expect(saved.chapters?.[1].content).toBe('在整理期间手动改过');
      expect(saved.novelStoryAnalysis?.chapterSummaries).toEqual([expect.objectContaining({ chapter: 8, events: '登岸查验船单' })]);
      expect(saved.novelStoryAnalysis?.layeredSummaries).toBeUndefined();
    } else {
      await expect(confirm).rejects.toThrow(scenario === '本章被手改' ? /定稿期间发生变化/ : /状态摘要不完整/);
      const saved = store.getState().novels[0];
      expect(saved.chapters?.[0].status).toBe('draft');
      expect(saved.chapters?.[0].content).toBe(scenario === '本章被手改' ? '在整理期间手动改过' : chapter.content);
      expect(saved.novelStoryAnalysis).toBeUndefined();
    }
    expect(llmState.messages.map(call => call.purpose)).toEqual(['story-state-delta']);
    expect(llmState.messages[0].content).toContain(chapter.content);
  });

  it('撤销上一轮时只移除最后一次追加，保留此前正文', async () => {
    const item = novel();
    const store = await storeFor(item);
    const chapterId = await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800 });
    await store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800 });
    expect(chapterId).toBeTruthy();
    await store.getState().undoNovelChapterLastRound(item.id, chapterId!);
    expect(store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId)?.content).toBe('第一轮正文');
  });

  it('正文请求失败时保留已经流出的前缀，恢复时继续同一章', async () => {
    llmState.failProseOnce = true;
    const item = novel();
    const store = await storeFor(item);
    await expect(store.getState().rewriteNovelNextChapter(item.id, { targetChapterIndex: 8, targetWords: 1800 })).rejects.toThrow('模拟正文请求失败');
    const paused = store.getState().novels[0]?.novelGenerationJobs?.at(-1);
    const chapterId = paused?.chapterId;
    expect(chapterId).toBeTruthy();
    expect(store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId)?.content).toBe('第一轮正文');
    await store.getState().resumeNovelGenerationJob(item.id, paused!.jobId);
    expect(store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId)?.content).toContain('第一轮正文');
    expect(store.getState().novels[0]?.chapters?.find((entry) => entry.id === chapterId)?.content).toContain('第二轮正文');
  });

  it('恢复旧版已写完但待核对的任务时只保存草稿', async () => {
    const item = novel({
      chapters: [{ id: 'ch8', index: 8, title: '港口', goal: '', summary: '', content: '已写正文', status: 'draft', createdAt: '', updatedAt: '' }],
      novelGenerationJobs: [{
        jobId: 'old-review', kind: 'write', mode: 'continue', status: 'paused', chapterId: 'ch8', chapterIndex: 8,
        roundStartContent: '', accumulatedContent: '已写正文', draftPendingReview: true, draftNeedsContinuation: false,
        currentStep: '', startedAt: '', updatedAt: '', progress: 0.85,
      }],
    });
    const store = await storeFor(item);
    await store.getState().resumeNovelGenerationJob(item.id, 'old-review');
    expect(llmState.messages).toEqual([]);
    expect(store.getState().novels[0].chapters?.[0].content).toBe('已写正文');
    expect(store.getState().novels[0].novelGenerationJobs?.[0].status).toBe('completed');
  });
});
