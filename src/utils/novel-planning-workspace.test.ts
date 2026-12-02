import { describe, expect, it } from 'vitest';

import { serializeChapterMetadata } from '@/db/novel-metadata';
import { readNovelBlueprint } from '@/features/novel-creation/legacy-novel-adapter';
import { syncForeshadowings } from '@/services/novel-continuation-pipeline';
import { auditRewriteChapter, reviseRewriteChapter } from '@/services/novel-rewrite-pipeline';
import { buildChapterInstruction, hasChapterPlanning, normalizeChapterPlanning } from '@/utils/novel-chapter-planning';
import { formatNovelForeshadowingContext, importLegacyForeshadowings } from '@/utils/novel-foreshadowing-workspace';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import type { Novel, NovelForeshadowing } from '@/types/tavern';

const blueprint = {
  id: 'blueprint-1', title: '雾港', premise: '潮汐会带走记忆',
  protagonist: { identity: '旧身份', desire: '旧目标', obstacle: '无法相信任何人' },
  setting: '雾港的潮汐规则', stakes: '失败会失去妹妹', opening: '从失踪案开始', direction: '查清潮汐真相', tone: '克制悬疑', constraints: ['不写系统升级'],
  longForm: { engine: '每次选择都会改变潮汐', arcs: ['追查档案', '进入深海'], openThreads: ['妹妹身份', '档案馆秘密'] },
};

function novel(overrides: Record<string, unknown> = {}) {
  return {
    id: 'novel-1', name: '雾港', worldName: '雾港', worldEra: '潮汐规则',
    playerName: '玩家', playerPersona: '旧身份', playerMotive: '旧目标', playerProfession: '', playerAge: '', playerGender: '', playerHeight: '', playerWeight: '', playerAppearance: '', playerPersonality: '', playerSpeechStyle: '', playerBackground: '', playerHabits: '', playerStrengths: '', playerWeaknesses: '', playerSecrets: '', playerPrivacy: [], gameRules: '不写系统升级',
    writingStyle: '第三人称，克制', cast: [], foundationPrompt: '',
    creationBlueprint: { planning: blueprint.longForm, storyCore: { premise: blueprint.premise, theme: blueprint.tone, ending: blueprint.direction } },
    projectBrief: { premise: blueprint.premise, theme: blueprint.tone, ending: blueprint.direction, firstChapterGoal: blueprint.opening },
    foreshadowings: [], ...overrides,
  } as unknown as Novel;
}

describe('novel planning workspace contracts', () => {
  it('injects approved character card facts even before runtime analysis exists', () => {
    const context = buildNovelCharacterContext(novel({
      cast: [{
        id: 'hero', name: '邱楚逸', aliases: [], profession: '信息安全专业学生', age: '20', gender: '男',
        height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '',
        dossierV2: { version: 2, public: { birthDate: '', residence: '春华院5号楼317室', bodyFat: '', measurements: '', shoeSize: '', bodyStats: '', clothingStyle: '', personalityAndLife: '' }, private: { variant: 'male', portraitUri: '', sexualResponse: '', intimacyProfile: '', penis: '', testiclesAndPubicHair: '', anus: '', intimateBody: '' } },
      }],
      novelStoryAnalysis: undefined,
    }), '邱楚逸 同寝室友');
    expect(context).toContain('职业：信息安全专业学生');
    expect(context).toContain('居住地：春华院5号楼317室');
  });

  it('imports legacy threads once and preserves the old blueprint', () => {
    const source = novel();
    const imported = importLegacyForeshadowings(source);
    expect(imported).toHaveLength(2);
    expect(importLegacyForeshadowings({ ...source, foreshadowings: imported } as Novel)).toEqual(imported);
    expect(readNovelBlueprint(source).longForm.openThreads).toEqual(blueprint.longForm.openThreads);
  });

  it('distinguishes planned, fulfilled and abandoned hooks in context', () => {
    const items: NovelForeshadowing[] = [
      { id: 'a', keyword: '钟声', description: '待埋设', status: 'open', plantedChapterIndex: 0, createdAt: '2026-01-01', note: '' },
      { id: 'b', keyword: '钥匙', description: '已回收', status: 'fulfilled', plantedChapterIndex: 2, fulfilledChapterIndex: 5, createdAt: '2026-01-01', note: '' },
      { id: 'c', keyword: '旧名册', description: '不要重提', status: 'dropped', plantedChapterIndex: 0, createdAt: '2026-01-01', note: '' },
    ];
    const context = formatNovelForeshadowingContext(novel({ foreshadowings: items }));
    expect(context).toContain('待埋设');
    expect(context).toContain('已回收（第5章）');
    expect(context).toContain('已放弃（不要重新引入）');
    expect(formatNovelForeshadowingContext(novel({ foreshadowings: [
      { id: 'future', keyword: '未来回收', description: '尚未发生', status: 'fulfilled', plantedChapterIndex: 1, fulfilledChapterIndex: 5, createdAt: '2026-01-01', note: '' },
      { id: 'due', keyword: '未来节点', description: '尚未到期', status: 'open', plantedChapterIndex: 1, dueAfterChapterIndex: 5, createdAt: '2026-01-01', note: '' },
    ] }), 3)).not.toMatch(/未来回收|未来节点/);
  });

  it('does not let locked or resolved hooks get rewritten by audit sync', () => {
    const locked: NovelForeshadowing = { id: 'a', keyword: '钟声', description: '作者描述', status: 'open', plantedChapterIndex: 0, createdAt: '2026-01-01', note: '', locked: true };
    const fulfilled: NovelForeshadowing = { id: 'b', keyword: '钥匙', description: '已回收', status: 'fulfilled', plantedChapterIndex: 1, fulfilledChapterIndex: 3, createdAt: '2026-01-01', note: '' };
    const next = syncForeshadowings([locked, fulfilled], [
      { keyword: '钟声', description: 'AI改写', planted: true },
      { keyword: '钥匙', description: 'AI重新埋设', planted: true },
    ], 8);
    expect(next).toEqual([locked, fulfilled]);
  });

  it('serializes planning metadata without chapter body', () => {
    const serialized = JSON.parse(serializeChapterMetadata({ id: 'c', index: 1, title: '第一章', goal: '调查', planning: { conflict: '冲突', keyEvents: '', participants: '', scene: '' }, content: '正文' }));
    expect(serialized.planning.conflict).toBe('冲突');
    expect(serialized.content).toBeUndefined();
  });

  it('preserves legacy planning metadata without injecting conflicting instructions', () => {
    const planning = normalizeChapterPlanning({ conflict: '门禁冲突', keyEvents: 123 });
    expect(planning).toEqual({ conflict: '门禁冲突', keyEvents: '', participants: '', scene: '' });
    expect(hasChapterPlanning(planning)).toBe(true);
    const instruction = buildChapterInstruction('继续调查', planning);
    expect(instruction).toContain('继续调查');
    expect(instruction).toBe('继续调查');
    expect(instruction).not.toContain('门禁冲突');
    expect(instruction).not.toContain('undefined');
  });

  it('uses the current protagonist card when reading a legacy blueprint', () => {
    const current = novel({ cast: [{ id: 'p', name: '主角', isProtagonist: true, profession: '现任身份', motive: '现任目标' }] });
    const read = readNovelBlueprint(current);
    expect(read.protagonist).toMatchObject({ identity: '现任身份', desire: '现任目标' });
  });

  it('includes manual foreshadowings and writing style in writer context', () => {
    const context = buildNovelCharacterContext(novel({ foreshadowings: [{ id: 'f', keyword: '钟声', description: '只在雨夜响起', status: 'open', plantedChapterIndex: 0, createdAt: '2026-01-01', note: '' }] }), '第1章');
    expect(context).toContain('作者指定写作风格');
    expect(context).toContain('钟声');
    expect(context).toContain('待埋设');
  });

  it('keeps future planted hooks and the opening brief out of later turns', () => {
    const longEra = '核心世界背景'.repeat(500);
    const source = novel({
      worldEra: longEra,
      initialStoryState: '开篇状态标记',
      projectBrief: { firstChapterGoal: '开篇目标标记' },
      foreshadowings: [
        { id: 'now', keyword: '当前线索', description: '当前可用', status: 'open', plantedChapterIndex: 1, createdAt: '', note: '' },
        { id: 'future', keyword: '未来线索标记', description: '未来才埋设', status: 'open', plantedChapterIndex: 8, createdAt: '', note: '' },
      ],
    });
    const first = buildNovelCharacterContext(source, '第1章', '');
    const later = buildNovelCharacterContext(source, '第1章', '本章已有正文', undefined, { continuation: true });
    expect(first).toContain('开篇目标标记');
    expect(first).not.toContain('未来线索标记');
    expect(first).toContain('核心世界背景');
    expect(later).not.toContain('开篇目标标记');
    expect(later).not.toContain('开篇状态标记');
    expect(later).not.toContain('核心世界背景');
  });

  it('uses only the requested chapter outline and strips prior context on continuation', () => {
    const source = novel({
      outline: {
        summary: '全书方向', updatedAt: '', volumes: [{ id: 'v1', title: '第一卷', summary: '后续卷方向：不要提前泄露', chapters: [
          { index: 3, title: '目标章', goal: '目标章目标', characterChange: '目标章变化' },
          { index: 4, title: '后续章', goal: '后续章秘密' },
        ] }],
      },
      worldEra: '不应在同章续写注入', gameRules: '硬规则',
      sceneState: { summary: '上一轮场景摘要', participantIds: [] },
    });
    const context = buildNovelCharacterContext(source, '第4章 用户要求写第3章', '已有正文', undefined, { continuation: true, chapterIndex: 3 });
    expect(context).toContain('目标章目标');
    expect(context).not.toContain('后续章秘密');
    expect(context).not.toContain('后续卷方向');
    expect(context).not.toContain('不应在同章续写注入');
    expect(context).not.toContain('上一轮场景摘要');
  });

  it('keeps hard rules and chapter guidance while continuation retrieval stays query-scoped', () => {
    const source = novel({
      gameRules: '硬规则：不得写系统升级',
      cast: [
        { id: 'a', name: '甲', aliases: ['阿甲'], isProtagonist: true },
        { id: 'b', name: '乙', aliases: ['阿乙'], contextMode: 'resident', isProtagonist: false },
      ],
      characterDossiers: [],
      loreEntries: [
        { id: 'lore-hit', type: 'lore', name: '潮汐钟', aliases: ['钟声'], content: '潮汐钟只在雨夜响起。', enabled: true, updatedAt: '' },
        { id: 'lore-disabled', type: 'lore', name: '禁用设定', aliases: ['禁用'], content: '不应注入。', enabled: false, updatedAt: '' },
        { id: 'lore-stale', type: 'lore', name: '过期设定', aliases: ['过期'], content: '不应注入。', enabled: true, stale: true, updatedAt: '' },
      ],
      novelStoryAnalysis: {
        stateVersion: 1, updatedAt: '', sourceFingerprint: '', chapterSummaries: [],
        characters: [
          { id: 'a', name: '甲', aliases: ['阿甲'], role: '主角' },
          { id: 'b', name: '乙', aliases: ['阿乙'], role: '配角' },
        ],
        characterStates: [
          { characterId: 'a', atChapter: 2, currentState: '甲的当前状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], stale: false },
          { characterId: 'b', atChapter: 2, currentState: '乙的当前状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], stale: false },
        ],
        relationships: [], worldFacts: [], hooks: [], styleProfile: { pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '' },
      },
      outline: {
        summary: '全书方向', updatedAt: '', volumes: [{ id: 'v1', title: '第一卷', summary: '', chapters: [
          { index: 3, title: '目标章', goal: '本章指导' },
        ] }],
      },
      sceneState: { summary: '不要重复整场景', participantIds: ['b'] },
    });
    const context = buildNovelCharacterContext(source, '第3章', '前文原文，不应重复', undefined, {
      continuation: true, continuationQuery: '阿甲敲响钟声', chapterIndex: 3,
    });
    expect(context).toContain('硬规则：不得写系统升级');
    expect(context).toContain('本章指导');
    expect(context).toContain('甲的当前状态');
    expect(context).toContain('潮汐钟只在雨夜响起');
    expect(context).not.toContain('乙的当前状态');
    expect(context).not.toContain('不要重复整场景');
    expect(context).not.toContain('前文原文');
    expect(context).not.toContain('禁用设定');
    expect(context).not.toContain('过期设定');
    const fromDraft = buildNovelCharacterContext(source, '第3章', '乙听见了钟声。', undefined, { continuation: true, chapterIndex: 3 });
    expect(fromDraft).toContain('潮汐钟只在雨夜响起');
    expect(fromDraft).not.toContain('乙的当前状态');
    expect(fromDraft).not.toContain('乙听见了钟声。');
  });

  it('filters future character states and relationships by the target chapter', () => {
    const source = novel({
      cast: [
        { id: 'a', name: '甲', aliases: [], isProtagonist: true },
        { id: 'b', name: '乙', aliases: [], isProtagonist: false },
      ],
      novelStoryAnalysis: {
        stateVersion: 1, updatedAt: '', sourceFingerprint: '', chapterSummaries: [],
        characters: [{ id: 'a', name: '甲', aliases: [], role: '主角' }, { id: 'b', name: '乙', aliases: [], role: '配角' }],
        characterStates: [
          { characterId: 'a', atChapter: 2, currentState: '当前状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], stale: false },
          { characterId: 'a', atChapter: 8, currentState: '未来状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], stale: false },
        ],
        relationships: [
          { id: 'r1', fromCharacter: '甲', toCharacter: '乙', relation: '当前关系', description: '', atChapter: 2 },
          { id: 'r2', fromCharacter: '甲', toCharacter: '乙', relation: '未来关系', description: '', atChapter: 8 },
        ], worldFacts: [], hooks: [], styleProfile: { pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '' },
      },
    });
    const context = buildNovelCharacterContext(source, '第3章 甲与乙', '', undefined, { chapterIndex: 3 });
    expect(context).toContain('当前状态');
    expect(context).not.toContain('未来状态');
    expect(context).toContain('当前关系');
    expect(context).not.toContain('未来关系');
  });

  it('uses the single author instruction in audit and revision without legacy planning conflicts', async () => {
    const calls: string[] = [];
    const completion = async (messages: { content: string }[]) => {
      calls.push(messages.map((message) => message.content).join('\n'));
      return { content: JSON.stringify({ score: 80, issues: [{ severity: 'warning', category: 'plot', description: '需要调整', evidence: '证据', suggestion: '调整', repairScope: 'local' }] }), promptTokens: 1, completionTokens: 1 };
    };
    const chapter = { id: 'c', index: 1, title: '第一章', goal: '调查旧港', content: '原章节正文', planning: { conflict: '门禁冲突', keyEvents: '发现钥匙', participants: '主角', scene: '旧港' }, status: 'draft', summary: '', createdAt: '2026-01-01', updatedAt: '2026-01-01' } as never;
    await auditRewriteChapter({ novelName: '雾港', chapter, analysis: null, plan: null, forecast: null, recentChapters: [], userGuide: { endingPreference: '', targetLength: '', mustKeep: '', mustAvoid: '' }, completion: completion as never });
    await reviseRewriteChapter({ novelName: '雾港', chapter, audit: { issues: [{ id: 'i', severity: 'warning', category: 'plot', description: '需要调整', evidence: '证据', suggestion: '调整', repairScope: 'local' }], score: 80, passed: false } as never, completion: (async (messages: { content: string }[]) => { calls.push(messages.map((message) => message.content).join('\n')); return { content: '修订正文', promptTokens: 1, completionTokens: 1 }; }) as never });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('调查旧港');
    expect(calls[0]).not.toContain('门禁冲突');
    expect(calls[1]).toContain('调查旧港');
    expect(calls[1]).not.toContain('发现钥匙');
    expect(calls[1]).toContain('原章节正文');
  });
});
