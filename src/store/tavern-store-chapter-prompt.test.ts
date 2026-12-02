import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import type { Novel, NovelChapter } from '@/types/tavern';
import type { requestCompletionWithUsage } from '@/services/llm';
import { createEmptyNovelConversation } from './tavern-store-persistence';
import { resolveNovelOutlineOptions } from '@/utils/novel-outline-options';

const llmState = vi.hoisted(() => ({
  calls: [] as { purpose?: string; messages: { role: string; content: string }[] }[],
}));

(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = false;
Object.assign(globalThis, { requestAnimationFrame: (callback: (time: number) => void) => { callback(0); return 0; }, cancelAnimationFrame: vi.fn() });

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) },
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  InteractionManager: { runAfterInteractions: (task: () => void) => task() },
  NativeModules: {}, Alert: { alert: vi.fn() }, Linking: { openURL: vi.fn() },
  Dimensions: { get: vi.fn(() => ({ width: 1200, height: 800 })) }, StyleSheet: { create: (value: unknown) => value },
}));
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
    requestCompletionWithUsage: vi.fn(async ({ messages, onDelta, purpose }: Parameters<typeof requestCompletionWithUsage>[0]) => {
      llmState.calls.push({ purpose, messages });
      if (purpose !== 'rewrite-write') throw new Error(`意外的写作请求 ${purpose}`);
      const turn = llmState.calls.filter((call) => call.purpose === 'rewrite-write').length + 1;
      const content = `第${turn}轮正文在自定义小说提示词约束下展开。${'正文'.repeat(1400)}`;
      onDelta?.(content);
      return { content, modelId: 'fixture-model', promptTokens: 10, completionTokens: 12, finishReason: 'stop' };
    }),
  };
});

const novelPrompt = '小说主提示：使用克制的第三人称叙事，严格遵守本作品设定。';

function makeNovel(overrides: Partial<Novel> = {}): Novel {
  return {
    id: 'chapter-prompt-test',
    name: '提示词测试小说',
    systemPrompt: novelPrompt,
    chapters: [],
    novelGenerationJobs: [],
    cast: [],
    loreEntries: [],
    novelDossiers: [],
    shortIntro: '', detailedIntro: '', writingStyle: '', shortTermMemoryPrompt: '', midTermMemoryPrompt: '', longTermMemoryPrompt: '',
    playerName: '测试作者', playerMotive: '', playerProfession: '', playerAge: '', playerGender: '', playerHeight: '', playerWeight: '',
    playerAppearance: '', playerPersonality: '', playerSpeechStyle: '', playerBackground: '', playerHabits: '', playerStrengths: '',
    playerWeaknesses: '', playerSecrets: '', worldName: '', worldEra: '', worldConflict: '', worldTone: '', mainPlot: '',
    gameRules: '', autoSuggestRoutes: false, relationGraphEnabled: true, characterCardAppearanceId: '', relationGraphs: [], openingMessage: '',
    defaultModelId: '',

    playerPersona: '',
    initialStoryState: '',
    outline: { volumes: [] },
    continuationSettings: {
      targetWords: 3000,
      lookbackChapters: 0,
      maxContextChars: 20000,
      autoAudit: false,
      autoForeshadowingTrack: true,
      useAntiAiRules: true,
      useOutline: true,
    },
    ...overrides,
  } as Novel;
}

function finalChapter(index: number, content: string, scene = ''): NovelChapter {
  return {
    id: `chapter-${index}`, index, title: `第${index}章`, status: 'final', content, summary: '', goal: '', createdAt: '', updatedAt: '',
    planning: { conflict: '', keyEvents: '', participants: '', scene },
  };
}

async function loadStore(contextWindowTokens = 32000) {
  const { useTavernStore } = await import('./tavern-store');
  const provider = {
    ...useTavernStore.getState().providers.deepseek,
    apiKey: 'fixture-key',
    selectedModel: 'fixture-model',
    contextWindowTokens,
    isActive: true,
  };
  useTavernStore.setState({
    providers: { deepseek: provider },
    novels: [],
  });
  return useTavernStore;
}

describe('chapter writing uses the novel system prompt', () => {
  beforeEach(() => {
    llmState.calls.length = 0;
  });

  it('passes a new novel custom prompt to the first chapter request', async () => {
    const store = await loadStore();
    const novel = makeNovel();
    store.setState({ novels: [novel] });

    await store.getState().rewriteNovelNextChapter(novel.id, { userInstruction: '从冲突场景开始' });

    const writingCalls = llmState.calls.filter((call) => call.purpose === 'rewrite-write');
    expect(writingCalls.length).toBeGreaterThan(0);
    expect(writingCalls[0].messages[0]).toMatchObject({ role: 'system' });
    expect(writingCalls.every((call) => call.messages[0].content.includes(novelPrompt))).toBe(true);
  });

  it('uses the modified novel prompt when writing a subsequent chapter', async () => {
    const store = await loadStore();
    const first: NovelChapter = {
      id: 'chapter-1', index: 1, title: '第一章', summary: '', goal: '', content: '已发生的正文', status: 'final', aiGenerated: true,
      createdAt: '', updatedAt: '',
    };
    const novel = makeNovel({ chapters: [first], systemPrompt: '旧版小说主提示。' });
    store.setState({ novels: [novel] });
    const updatedNovel = { ...novel, systemPrompt: '修改后的小说主提示：保持冷峻悬疑语气。' };
    store.setState({ novels: [updatedNovel] });

    await store.getState().rewriteNovelNextChapter(novel.id, { userInstruction: '继续第二章' });

    const writingCalls = llmState.calls.filter((call) => call.purpose === 'rewrite-write');
    expect(writingCalls.length).toBeGreaterThan(0);
    expect(writingCalls.every((call) => call.messages[0].content.includes(updatedNovel.systemPrompt))).toBe(true);
  });

  it('treats the prior prose setting as a ceiling', async () => {
    const store = await loadStore();
    const chapters: NovelChapter[] = Array.from({ length: 3 }, (_, index) => ({
      id: `history-${index}`, index: index + 1, title: `章${index + 1}`, summary: '', goal: '',
      content: `${'前文'.repeat(1100)}独有前文标记${index + 1}`, status: 'final', createdAt: '', updatedAt: '',
    }));
    const novel = makeNovel({ chapters });
    novel.continuationSettings!.recentProseChars = 2000;
    store.setState({ novels: [novel] });
    await store.getState().rewriteNovelNextChapter(novel.id);
    const prompt = llmState.calls.find((call) => call.purpose === 'rewrite-write')?.messages[0].content ?? '';
    expect(prompt).toContain(chapters[2].content.slice(-2000));
    expect(prompt).not.toContain(chapters[2].content);
    expect(prompt).not.toContain(chapters[0].content);
    expect(prompt).not.toContain(chapters[1].content);
  });

  it('distinguishes omitted image fields from explicitly cleared ones', async () => {
    const store = await loadStore();
    const novel = makeNovel({ coverImageUri: 'cover.png', chatBackgroundUri: 'background.png' });
    store.setState({ novels: [novel] });
    store.getState().updateNovel(novel.id, { name: '改名' });
    expect(store.getState().novels[0].coverImageUri).toBe('cover.png');
    store.getState().updateNovel(novel.id, { coverImageUri: undefined, chatBackgroundUri: undefined });
    expect(store.getState().novels[0].coverImageUri).toBeUndefined();
    expect(store.getState().novels[0].chatBackgroundUri).toBeUndefined();
  });

  it('keeps the novel prompt when resuming a segmented chapter job', async () => {
    const store = await loadStore();
    const draft: NovelChapter = {
      id: 'chapter-resume', index: 1, title: '第一章', summary: '', goal: '',
      content: '第一段已经写好的正文', status: 'draft', aiGenerated: true, createdAt: '', updatedAt: '',
    };
    const novel = makeNovel({
      chapters: [draft],
      continuationSettings: {
        targetWords: 3000, lookbackChapters: 0, maxContextChars: 20000, autoAudit: false,
        autoForeshadowingTrack: true, useAntiAiRules: true, useOutline: true,
      },
      novelGenerationJobs: [{
        jobId: 'resume-write', kind: 'write', mode: 'continue', status: 'paused', progress: 0.5,
        currentStep: '已暂停', startedAt: '', updatedAt: '', chapterIndex: 1, chapterId: draft.id,
        segmentIndex: 1, totalSegments: 2, accumulatedContent: draft.content, userInstruction: '', retryCount: 1,
      }],
    });
    store.setState({ novels: [novel] });

    await store.getState().resumeNovelGenerationJob(novel.id, 'resume-write');

    const writingCalls = llmState.calls.filter((call) => call.purpose === 'rewrite-write');
    expect(writingCalls).toHaveLength(1);
    expect(writingCalls[0].messages[0].content).toContain(novelPrompt);
  });

  it('keeps an explicitly selected chapter for a plain continue request', async () => {
    const store = await loadStore();
    const novel = makeNovel({
      outline: { summary: '持续主线', updatedAt: '', volumes: [{ id: 'v1', title: '第一卷', summary: '持续推进', chapters: [
        { index: 8, title: '第八章', goal: '调查港口' },
        { index: 9, title: '第九章', goal: '离开港口' },
      ] }] },
    });
    store.setState({ novels: [novel] });
    const firstId = await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8, targetWords: 1800, userInstruction: '现在写第八章' });
    const secondId = await store.getState().rewriteNovelNextChapter(novel.id, { targetWords: 1800, userInstruction: '继续' });
    expect(secondId).toBe(firstId);
    expect(store.getState().novels[0]?.chapters?.filter((chapter) => chapter.status === 'draft')).toHaveLength(1);
    expect(store.getState().novels[0]?.chapters?.[0]?.index).toBe(8);
  });

  it('第八章首轮用定稿前文，第二轮只用当前章纲、编辑后的全文和新要求', async () => {
    const store = await loadStore();
    const firstBody = '上一章独有的红色封蜡';
    const novel = makeNovel({
      chapters: [{ id: 'c7', index: 7, title: '前章', goal: '', summary: '', status: 'final', content: firstBody, createdAt: '', updatedAt: '' }],
      worldEra: '雾港：船只要在黎明入关。南关：沙路封闭。',
      gameRules: '市民不得使用读心术',
      writingStyle: '作者要求短句叙事',
      outline: { summary: '全书终局秘密', updatedAt: '', volumes: [{ id: 'v', title: '卷', summary: '整卷结尾秘密', chapters: [
        { index: 8, title: '雾港', goal: '在雾港查验船单', endingHook: '名单上缺了一人' },
        { index: 9, title: '九', goal: '第九章独有的真相' },
      ] }] },
    });
    const legacy = { ...createEmptyNovelConversation(novel.id, '', ''), longTermMemory: '旧851长期记录', shortTermMemories: ['旧851近期记录'] };
    store.setState({ novels: [novel], novelConversationMeta: { [novel.id]: legacy } });
    const chapterId = await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8, userInstruction: '先写第8章，不要进入第9章' });
    const joined = (turn: number) => llmState.calls[turn].messages.map(message => message.content).join('\n');
    const first = joined(0);
    for (const marker of [firstBody, '在雾港查验船单', '船只要在黎明入关']) expect(first).toContain(marker);
    for (const marker of ['全书终局秘密', '整卷结尾秘密', '第九章独有的真相', '沙路封闭', '旧851']) expect(first).not.toContain(marker);
    const edited = '作者改写的开头。' + '潮声不断。'.repeat(400) + '门栓刚刚落下。';
    store.getState().updateNovelChapter(novel.id, chapterId!, { content: edited });
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8, userInstruction: '这轮只写敲门声', targetWords: 1800 });
    expect(llmState.calls.map(call => call.purpose)).toEqual(['rewrite-write', 'rewrite-write']);
    const second = joined(1);
    expect(second.split(edited)).toHaveLength(2);
    expect(second).toContain('市民不得使用读心术');
    for (const marker of ['在雾港查验船单', '名单上缺了一人', '这轮只写敲门声', '作者要求短句叙事', '1800']) expect(second).toContain(marker);
    for (const marker of [firstBody, '船只要在黎明入关', '先写第8章', '整卷结尾秘密', '第九章独有的真相', '旧851']) expect(second).not.toContain(marker);
    expect(store.getState().novelConversationMeta[novel.id]).toEqual(legacy);
  });

  it('sends a saved chapter requirement when no outline exists', async () => {
    const store = await loadStore();
    const novel = makeNovel({ chapters: [{ id: 'c8', index: 8, title: '港口', goal: '船长不能透露真名', summary: '', status: 'draft', content: '船长上岸。', createdAt: '', updatedAt: '' }] });
    store.setState({ novels: [novel] });
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8 });
    expect(llmState.calls[0].messages.at(-1)?.content).toContain('船长不能透露真名');
  });

  it('keeps the legacy whole-chapter estimate when the author changes the per-reply length', async () => {
    const store = await loadStore();
    const novel = makeNovel();
    store.setState({ novels: [novel] });
    store.getState().updateNovelContinuationSettings(novel.id, { targetWords: 1000 });
    expect(resolveNovelOutlineOptions(store.getState().novels[0], { targetChapterCount: 10 }).targetWords).toBe(30000);
    store.getState().updateNovelContinuationSettings(novel.id, { outlineWordsPerChapter: 6000 });
    expect(resolveNovelOutlineOptions(store.getState().novels[0], { targetChapterCount: 10 }).targetWords).toBe(60000);
    expect(store.getState().novels[0].continuationSettings?.targetWords).toBe(1000);
  });

  it('opens on the last scene and does not fill a roomy window with unrelated chapters', async () => {
    const store = await loadStore(64000);
    const chapters = [
      finalChapter(6, '城外的旧营地，众人散去。'),
      finalChapter(7, '不相关的早市叫卖。\n\n***\n\n守卫伸手拦住来客。\n“你从哪里来？”'),
    ];
    const novel = makeNovel({ chapters });
    store.setState({ novels: [novel] });
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8 });
    const prompt = llmState.calls[0].messages[0].content;
    expect(prompt).toContain('守卫伸手拦住来客。\n“你从哪里来？”');
    expect(prompt).not.toMatch(/旧营地|早市叫卖/);
  });

  it('can recover the start of an explicitly shared scene across consecutive chapter boundaries', async () => {
    const store = await loadStore();
    const novel = makeNovel({ chapters: [
      finalChapter(5, '清晨的作坊，铁匠开炉。', '清晨作坊'),
      finalChapter(6, '晚市的铜锣。\n\n---\n\n守卫要求来客出示通行证。', '夜里城门'),
      finalChapter(7, '来客把通行证慢慢递过去。', '夜里城门'),
    ] });
    store.setState({ novels: [novel] });
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8 });
    const prompt = llmState.calls[0].messages[0].content;
    expect(prompt).toContain('守卫要求来客出示通行证。');
    expect(prompt).toContain('来客把通行证慢慢递过去。');
    expect(prompt).not.toMatch(/清晨的作坊|晚市的铜锣/);
  });

  it.each([true, false])('uses only the handoff for an explicit scene change (outline end: %s)', async (outlineEnd) => {
    const store = await loadStore();
    const novel = makeNovel({
      chapters: [finalChapter(7, '整段追逐起于城墙。\n风里只剩空鞍的马。', '城墙')],
      outline: { volumes: [], summary: '', updatedAt: '', chapters: [{ index: 7, title: '前章', goal: '', sceneEnd: outlineEnd }] },
    });
    store.setState({ novels: [novel] });
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8, planning: { conflict: '', participants: '', keyEvents: '', scene: outlineEnd ? '城墙' : '翌日客栈' } });
    const prompt = llmState.calls[0].messages[0].content;
    expect(prompt).toContain('风里只剩空鞍的马。');
    expect(prompt).not.toContain('整段追逐起于城墙。');
  });

  it('passes explicitly supplied event passages on either turn without automatically reading an old chapter', async () => {
    const store = await loadStore();
    const excerpt = '两人合力抵住石门，直到第三声钟响。';
    const old = finalChapter(18, '旧章无关的开头。' + excerpt);
    const novel = makeNovel({chapters: [old]});
    store.setState({ novels: [novel] });
    const reference = { eventId: 'gates', label: '秘境石门', sourceChapterId: old.id, sourceChapterIndex: 18, excerpt };
    for (const userInstruction of ['写两人的重逢', '继续说当年的事']) {
      await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 50, userInstruction, eventEvidence: [
        reference, { ...reference, sourceChapterId: 'foreign-chapter', excerpt: '另一本书的段落' },
      ] });
      const prompt = llmState.calls.at(-1)!.messages[0].content;
      expect(prompt).toContain(excerpt);
      expect(prompt).not.toMatch(/另一本书的段落|旧章无关的开头/);
    }
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 50, userInstruction: '转回眼前的话题' });
    expect(llmState.calls.at(-1)!.messages[0].content).not.toMatch(/已选事件原文证据|第三声钟响/);
    expect(llmState.calls.map(call => call.purpose)).toEqual(['rewrite-write', 'rewrite-write', 'rewrite-write']);
  });

  it('keeps the latest prior ending in a small model window without trimming the author instruction', async () => {
    const store = await loadStore();
    const chapter: NovelChapter = { id: 'long', index: 7, title: '上章', goal: '', summary: '', status: 'final', content: '上章开场。' + '港'.repeat(24000) + '七章结尾的独有标记。', createdAt: '', updatedAt: '' };
    const novel = makeNovel({ chapters: [chapter] });
    store.setState({ novels: [novel] });
    await store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8, userInstruction: '新章要求逐字保留' });
    const sent = llmState.calls[0].messages.map(message => message.content).join('\n');
    expect(sent).not.toContain('上章开场。');
    expect(sent).toContain('七章结尾的独有标记。');
    expect(sent).toContain('新章要求逐字保留');
  });

  it('reports an oversized current chapter without sending a shortened draft', async () => {
    const store = await loadStore();
    const existing = '作者的完整正文。'.repeat(3500);
    const novel = makeNovel({ chapters: [{ id: 'eight', index: 8, title: '', goal: '', summary: '', status: 'draft', content: existing, createdAt: '', updatedAt: '' }] });
    store.setState({ novels: [novel] });
    await expect(store.getState().rewriteNovelNextChapter(novel.id, { targetChapterIndex: 8 })).rejects.toThrow('超过当前模型可用输入预算');
    expect(llmState.calls).toHaveLength(0);
    expect(store.getState().novels[0].chapters?.[0].content).toEqual(existing);
  });

});
