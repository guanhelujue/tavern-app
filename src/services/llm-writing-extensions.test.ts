import { describe, expect, it } from 'vitest';
import { buildRewriteContext } from './novel-rewrite-pipeline';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import { buildWritingPromptExtensionBlocks } from '@/utils/writing-prompt-extensions';
import type { Novel } from '@/types/tavern';

const novel = (overrides: Partial<Novel> = {}): Novel => ({
  id: 'novel-test', name: '测试小说', shortIntro: '', detailedIntro: '', foundationPrompt: '基础设定',
  worldName: '测试世界', worldEra: '近未来', worldConflict: '城市与荒野的冲突', worldTone: '冷峻',
  gameRules: '不可逆转的选择会留下代价', writingStyle: '', mainPlot: '', initialStoryState: '',
  cast: [], characterDossiers: [], loreEntries: [], relationGraphs: [], chapters: [], createdAt: '', updatedAt: '',
  ...overrides,
} as Novel);

describe('writing context boundaries', () => {
  it('builds rewrite context from the novel prompt and current chapter request', () => {
    const result = buildRewriteContext({
      novelName: '测试小说', novelSystemPrompt: '只保留第三人称叙事。', writingDirectives: '本轮只写新增正文。',
      chapterIndex: 8, analysis: null, plan: null, forecast: null, lastChapter: null, recentChapters: [],
      userGuide: { endingPreference: '', targetLength: '', mustKeep: '', mustAvoid: '' }, targetWords: 1800,
    });
    expect(result.systemPrompt).toContain('只保留第三人称叙事');
    expect(result.systemPrompt).toContain('本轮只写新增正文');
    expect(result.userPrompt).toContain('第8章');
  });

  it('keeps narrative character context scoped to the ordinary novel object', () => {
    const result = buildNovelCharacterContext(novel({
      quickTravel: {
        activeWorldId: 'old-harbour',
        config: { enabled: true, globalRules: '旧系统要求每章结算' },
        worlds: [{ id: 'old-harbour', name: '废弃港口', worldRules: '旧港只在夜里出现',
          outline: { volumes: [], chapters: [{ index: 8, title: '废弃章纲', goal: '完成旧世界任务' }] } }],
      },
      outline: { summary: '', volumes: [], updatedAt: '', chapters: [{ index: 8, title: '入港', goal: '寻找失踪的船长' }] },
      cast: [{ id: 'c1', name: '林默', gender: '男', age: '30', height: '', weight: '', profession: '调查员', appearance: '', personality: '克制', background: '', motive: '', speechStyle: '', isProtagonist: true, aiSummary: undefined, dossierV2: undefined }],
    }), '第8章进入港口');
    expect(result).toContain('测试世界');
    expect(result).toContain('寻找失踪的船长');
    expect(result).not.toMatch(/废弃港口|旧港只在夜里出现|完成旧世界任务|旧系统要求每章结算/);
  });

  it('injects only enabled writing extensions', () => {
    const text = buildWritingPromptExtensionBlocks({
      modEnabled: true,
      modLibrary: [
        { id: 'active', name: '主动 MOD', content: '主动扩展', enabled: true },
        { id: 'disabled', name: '停用 MOD', content: '不应注入', enabled: false },
      ],
    }).join('\n');
    expect(text).toContain('主动扩展');
    expect(text).not.toContain('不应注入');
  });

  it('uses the current draft as the chapter window and omits broad plot history', () => {
    const result = buildRewriteContext({
      novelName: '测试小说', novelSystemPrompt: '', chapterIndex: 8,
      characterContext: '当前人物状态：林默在港口。', analysis: {
        stateVersion: 1, lastAnalyzedChapter: 7, chapterSummaries: [
          { chapter: 1, title: '旧章', events: '旧事件', stateChanges: '旧变化' },
        ], plotThreads: [{ id: 'future', title: '未来线', kind: 'main', description: '未来结局', progress: '尚未发生' }],
        timeline: [{ chapter: 7, subject: '旧事件', event: '旧时间线' }], characterStates: [], worldFacts: [], relationships: [], hooks: [],
        styleProfile: { pointOfView: '', pacing: '', languageFeatures: '', sentenceLength: '', dialogueRatio: '' },
      } as never, plan: { routeId: 'future-route', routeTitle: '未来路线', premise: '未来路线资料', beats: [] } as never,
      forecast: { forecastId: 'future-forecast', routeId: 'future-route', routes: [] } as never,
      mission: { goal: '跨章任务标记', mustAppearCharacterIds: [], mustAdvanceThreadIds: [], mustAdvanceHookIds: [] } as never,
      lastChapter: { id: 'last', index: 7, title: '上一章', content: '上一章结尾标记' } as never,
      recentChapters: [{ id: 'old', index: 7, title: '旧章', content: '旧章正文' } as never],
      currentDraftContent: '当前草稿正文', userGuide: { endingPreference: '', targetLength: '', mustKeep: '未来要求标记', mustAvoid: '' }, targetWords: 1800,
    });
    expect(result.systemPrompt).toContain('当前人物状态：林默在港口。');
    expect(result.systemPrompt).not.toContain('旧章正文');
    expect(result.systemPrompt).not.toContain('未来结局');
    expect(result.systemPrompt).not.toContain('旧时间线');
    expect(result.systemPrompt).not.toContain('跨章任务标记');
    expect(result.systemPrompt).not.toContain('上一章结尾标记');
    expect(result.systemPrompt).not.toContain('未来路线资料');
    expect(result.systemPrompt).not.toContain('未来要求标记');
  });

  it('does not project facts or character states created after the target chapter', () => {
    const result = buildRewriteContext({
      novelName: '测试小说', novelSystemPrompt: '', chapterIndex: 8, retrievalQuery: '港口',
      analysis: {
        stateVersion: 2, lastAnalyzedChapter: 9, chapterSummaries: [], plotThreads: [], timeline: [],
        characterStates: [
          { characterId: 'old', currentState: '第7章仍在港口', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 7 },
          { characterId: 'future', currentState: '第9章才抵达港口', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 9 },
        ],
        worldFacts: [
          { id: 'old-rule', subject: '港口旧规', content: '第7章已确认', canon: true, sourceChapter: 7, validFromChapter: 7 },
          { id: 'future-rule', subject: '港口新规', content: '第9章才成立', canon: true, sourceChapter: 9, validFromChapter: 9 },
        ],
        relationships: [], hooks: [], styleProfile: { pointOfView: '', pacing: '', languageFeatures: '', sentenceLength: '', dialogueRatio: '' },
      } as never,
      plan: null, forecast: null, lastChapter: null, recentChapters: [],
      userGuide: { endingPreference: '', targetLength: '', mustKeep: '', mustAvoid: '' }, targetWords: 1800,
    });
    expect(result.systemPrompt).toContain('港口旧规');
    expect(result.systemPrompt).not.toContain('港口新规');
    expect(result.systemPrompt).toContain('第7章仍在港口');
    expect(result.systemPrompt).not.toContain('第9章才抵达港口');
  });
});
