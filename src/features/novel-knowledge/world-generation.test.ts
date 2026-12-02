import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings, NovelCastCharacter, NovelLoreEntry } from '@/types/tavern';
import { SYSTEM_NOVEL_LORE_COLLECTIONS } from '@/constants/novel-lore';
import { requestCompletionWithUsage } from '@/services/llm';
import { buildLoreSummarySourceHash } from '@/utils/novel-lore';
import {
  buildWorldGenerationContext,
  generateNovelWorld,
  prepareWorldGenerationPatch,
  type WorldGenerationSource,
  type WorldSeed,
} from './world-generation';
import { canUseGenerationContext } from './generation-source-context';

vi.mock('@/services/llm', () => ({ requestCompletionWithUsage: vi.fn() }));

const request = vi.mocked(requestCompletionWithUsage);
const apiSettings = {
  baseUrl: 'https://example.test', apiKey: 'test-key', model: 'world-model', temperature: 0.3,
  maxTokens: 1000, contextWindowMessages: 20, streamingEnabled: true,
  requestTimeoutMs: 1000, requestRetryCount: 0, debugPromptInspectorEnabled: false,
  replyLengthPreset: 'normal', continuationOnTruncation: true,
} as ApiSettings;

const draft = { worldName: '潮汐沧溟', worldEra: '海潮倒流的时代。', gameRules: '禁止系统升级。' };
const hero: NovelCastCharacter = {
  id: 'hero', name: '沈砚', aliases: ['阿砚'], profession: '海图师', age: '', gender: '', height: '', weight: '',
  affiliation: '雾港', appearance: '', personality: '', speechStyle: '', background: '寻找妹妹。',
};

function novel(overrides: Partial<WorldGenerationSource> = {}): WorldGenerationSource {
  return {
    id: 'novel-1', name: '潮汐录', shortIntro: '失踪的妹妹留下潮汐密码。', detailedIntro: '主角从雾港出发，追查被篡改的海图。',
    worldName: '旧沧溟', worldEra: '旧背景', gameRules: '不写系统升级。',
    outline: { summary: '总纲：追查海图，揭开港口权力冲突。', volumes: [], updatedAt: '' },
    loreEntries: [
      { id: 'active', type: 'location', name: '雾港', aliases: ['海雾港'], content: '北岸贸易港。', enabled: true, stale: false, updatedAt: '' },
      { id: 'disabled', type: 'location', name: '禁港', aliases: [], content: '不应进入提示词。', enabled: false, stale: false, updatedAt: '' },
    ],
    cast: [hero],
    ...overrides,
  };
}

const seeds: WorldSeed[] = [
  { type: 'location', name: '潮门', aliases: ['潮门城'], brief: '交通与秩序' },
  { type: 'faction', name: '雾港议会', aliases: [], brief: '权力与资源' },
];

function planReply(entries: WorldSeed[] = seeds) {
  return { content: JSON.stringify({ ...draft, entries }), promptTokens: 11, completionTokens: 17, model: 'world-model' };
}

function dossier(name: string, type: WorldSeed['type'] = 'location', content = `${name}完整档案`.repeat(80)) {
  return { type, name, aliases: [], content, aiSummary: `${name}摘要` };
}

function dossierReply(items: unknown[]) {
  return { content: JSON.stringify({ entries: items }), promptTokens: 3, completionTokens: 5, model: 'world-model' };
}

function coverageReply(entries: WorldSeed[] = []) {
  return { content: JSON.stringify({ entries }), promptTokens: 2, completionTokens: 3, model: 'world-model' };
}

function readyEntry(name: string): NovelLoreEntry {
  const entry = { ...dossier(name), id: `new-${name}`, enabled: true, updatedAt: '' } as unknown as NovelLoreEntry;
  return { ...entry, aiSummary: { text: `${name}摘要`, sourceHash: buildLoreSummarySourceHash(entry) } };
}

beforeEach(() => request.mockReset());

describe('generateNovelWorld', () => {
  it('continues a reviewed draft with additive background and preserves the original save context', async () => {
    const previous = readyEntry('潮门');
    request
      .mockResolvedValueOnce({ content: JSON.stringify({ worldName: '被模型忽略', worldEra: '旧背景', gameRules: '旧约束', worldEraAddition: '新增潮汐历法与沿岸驿站。', gameRulesAddition: '新增约束：不改变潮汐规律。', entries: [{ type: 'location', name: '盐灯镇', aliases: [], brief: '沿岸补充聚落' }] }), promptTokens: 2, completionTokens: 4, model: 'world-model' })
      .mockResolvedValueOnce(coverageReply())
      .mockResolvedValueOnce(dossierReply([dossier('盐灯镇')]));
    const result = await generateNovelWorld({
      novel: novel(), brief: '补充沿岸生活和历法。', apiSettings, maxTokens: 2000,
      continuation: { draft, entries: [previous], sourceContext: buildWorldGenerationContext(novel(), '首轮海港世界。'), originalBrief: '首轮海港世界。' },
    });
    expect(result.draft.worldName).toBe(draft.worldName);
    expect(result.draft.worldEra).toContain(draft.worldEra);
    expect(result.draft.worldEra).toContain('新增潮汐历法');
    expect(result.draft.gameRules).toContain('新增约束');
    expect(result.entries.map((entry) => entry.name)).toEqual(['潮门', '盐灯镇']);
    expect(result.brief).toBe('首轮海港世界。');
    expect(result.sourceContext).toBe(buildWorldGenerationContext(novel(), '首轮海港世界。'));
  });

  it('accepts concurrent appended lore while rejecting changed world facts', () => {
    const base = JSON.stringify({ currentWorld: { worldName: '潮汐录' }, savedLore: [{ id: 'old' }], reservedLoreNames: ['旧地'] });
    const appended = JSON.stringify({ currentWorld: { worldName: '潮汐录' }, savedLore: [{ id: 'old' }, { id: 'new' }], reservedLoreNames: ['旧地', '新地'] });
    const changed = JSON.stringify({ currentWorld: { worldName: '改名世界' }, savedLore: [{ id: 'old' }], reservedLoreNames: ['旧地'] });
    expect(canUseGenerationContext(base, appended)).toBe(true);
    expect(canUseGenerationContext(base, changed)).toBe(false);
  });

  it('chains global planning and sequential category deepening in batches of three', async () => {
    const manySeeds: WorldSeed[] = [
      ...seeds,
      { type: 'location', name: '逆潮湾', aliases: [], brief: '地貌' },
      { type: 'location', name: '沉钟台', aliases: [], brief: '遗迹' },
      { type: 'location', name: '白潮岛', aliases: [], brief: '岛屿' },
    ];
    request
      .mockResolvedValueOnce(planReply(manySeeds))
      .mockResolvedValueOnce(coverageReply())
      .mockResolvedValueOnce(dossierReply([manySeeds[0], manySeeds[2], manySeeds[3]].map((item) => dossier(item.name, item.type))))
      .mockResolvedValueOnce(dossierReply([dossier('白潮岛', 'location')]))
      .mockResolvedValueOnce(dossierReply([dossier('雾港议会', 'faction')]));
    const progress: string[] = [];
    const result = await generateNovelWorld({ novel: novel(), brief: '保留五位青年群像，规划海港世界。', apiSettings, maxTokens: 2000, onProgress: (message) => progress.push(message) });
    expect(request).toHaveBeenCalledTimes(5);
    expect(result.entries).toHaveLength(5);
    expect(result.entries[0].content.length).toBeGreaterThan(200);
    expect(result.entries[0].aiSummary?.sourceHash).toBe(buildLoreSummarySourceHash(result.entries[0]));
    expect(progress.length).toBe(5);
    expect(progress).toContain('正在核对遗漏…');
    const planningPrompt = request.mock.calls[0]?.[0].messages[0]?.content as string;
    expect(planningPrompt).not.toContain('五位');
    expect(planningPrompt).toContain('不从人物数量推导组织数量或一一对应关系');
    expect(request.mock.calls[1]?.[0].messages[1]?.content).toContain('plannedSeeds');
    const auditContext = JSON.parse(request.mock.calls[1]?.[0].messages[1]?.content as string);
    expect(auditContext.sourceWorld).toEqual(result.draft);
    expect(auditContext.authorRequest).toBe(result.brief);
    expect(request.mock.calls[2]?.[0].messages[1]?.content).toContain('mainOutline');
    expect(request.mock.calls[2]?.[0].messages[1]?.content).toContain('relevantCharacters');
    expect(request.mock.calls[3]?.[0].messages[1]?.content).toContain('previousGeneratedSummaries');
    expect(result.usage).toEqual({ promptTokens: 22, completionTokens: 35, modelId: 'world-model' });
  });

  it('does not impose a seed-count cap before staged deepening', async () => {
    const largeSeeds: WorldSeed[] = Array.from({ length: 31 }, (_, index) => ({
      type: 'location', name: `区域${index + 1}`, aliases: [], brief: '明确区域的空间与秩序',
    }));
    request.mockResolvedValueOnce(planReply(largeSeeds)).mockResolvedValueOnce(coverageReply());
    for (let index = 0; index < largeSeeds.length; index += 3) {
      request.mockResolvedValueOnce(dossierReply(largeSeeds.slice(index, index + 3).map((seed) => dossier(seed.name))));
    }
    const result = await generateNovelWorld({ novel: novel(), brief: '已有三十一处明确区域，逐一建档。', apiSettings, maxTokens: 2000 });
    expect(result.entries).toHaveLength(31);
    expect(request).toHaveBeenCalledTimes(13);
  });

  it('audits named regions and explicit world frameworks without genre-specific fixed quotas', async () => {
    const source = novel({
      worldEra: '世界包含北境、东域、南陆、西海、中央城五个明确区域；具名的“能力阶梯”由感知至统御，跨阶需要潮印承载且失败会损耗记忆；“议会—军府分权制”规定议会掌预算、军府掌军令，双方可互相否决。',
      outline: { summary: '总纲明确五位成员组成群像。', volumes: [], updatedAt: '' },
      loreEntries: [],
    });
    const planned: WorldSeed[] = [];
    const audited: WorldSeed[] = [
      { type: 'location', name: '北境', aliases: [], brief: '冰原与通行规矩' },
      { type: 'location', name: '东域', aliases: [], brief: '区域边界与交通' },
      { type: 'location', name: '南陆', aliases: [], brief: '区域边界与交通' },
      { type: 'location', name: '西海', aliases: [], brief: '区域边界与交通' },
      { type: 'location', name: '中央城', aliases: [], brief: '区域边界与交通' },
      { type: 'world', name: '能力阶梯', aliases: [], brief: '等级、能力边界与代价' },
      { type: 'world', name: '议会—军府分权制', aliases: [], brief: '预算与军令的权力边界、互相否决' },
    ];
    request.mockResolvedValueOnce({ content: JSON.stringify({ ...draft, entries: planned }) })
      .mockResolvedValueOnce(coverageReply(audited))
      .mockResolvedValueOnce(dossierReply(audited.slice(0, 3).map((seed) => dossier(seed.name, seed.type))))
      .mockResolvedValueOnce(dossierReply(audited.slice(3, 5).map((seed) => dossier(seed.name, seed.type))))
      .mockResolvedValueOnce(dossierReply(audited.slice(5).map((seed) => dossier(seed.name, seed.type))));
    const result = await generateNovelWorld({ novel: source, brief: '按资料完整建档。', apiSettings, maxTokens: 2000 });
    expect(result.entries.filter((entry) => entry.type === 'location')).toHaveLength(5);
    expect(result.entries.filter((entry) => entry.type === 'world').map((entry) => entry.name)).toEqual(['能力阶梯', '议会—军府分权制']);
    const auditContext = request.mock.calls[1]?.[0].messages[1]?.content as string;
    expect(auditContext).toContain('世界包含北境');
    expect(auditContext).toContain('plannedSeeds');
    expect(request.mock.calls[1]?.[0].messages[0]?.content).toContain('没有缺失内容时 entries 可为空');
    expect(request.mock.calls[1]?.[0].messages[0]?.content).toContain('具名且可独立查询');
    expect(request.mock.calls[0]?.[0].messages[0]?.content).toContain('不要在此重复完整档案');
  });

  it('filters a world dossier that exactly repeats the background while retaining the mixed batch', async () => {
    const world = { type: 'world' as const, name: '时代背景', aliases: [], brief: '世界背景' };
    const rule = { ...world, name: '写作约束' };
    const mechanism = { ...world, name: '潮汐历法', brief: '通航条件' };
    const location = { type: 'location' as const, name: '潮门', aliases: [], brief: '港口位置与交通' };
    request
      .mockResolvedValueOnce(planReply([world, rule, mechanism, location]))
      .mockResolvedValueOnce(coverageReply())
      .mockResolvedValueOnce(dossierReply([
        dossier(world.name, world.type, draft.worldEra),
        dossier(rule.name, rule.type, draft.gameRules),
        dossier(mechanism.name, mechanism.type, draft.worldEra + '潮汐历法只允许船队在满月通航。'),
      ]))
      .mockResolvedValueOnce(dossierReply([dossier(location.name, location.type)]));

    const result = await generateNovelWorld({ novel: novel(), brief: '补充港口世界。', apiSettings, maxTokens: 2000 });

    expect(result.entries.map((entry) => entry.name)).toEqual(['潮汐历法', '潮门']);
  });

  it.each([
    ['都市现实', '当代城市的单主角律师故事，不存在超自然现象。'],
    ['科幻', '空间站工程师调查设备事故，人物数量与叙事结构尚未确定。'],
    ['仙侠', '五位少年相识相交的群像故事，已有栖云野与墨家道两处设定。'],
  ])('keeps %s requirements in book context throughout generation without adding them to shared instructions', async (genre, summary) => {
    const source = novel({
      name: `${genre}作品`, shortIntro: summary, detailedIntro: '', worldName: '故事环境', worldEra: summary, gameRules: '',
      outline: { summary, volumes: [], updatedAt: '' }, cast: [], loreEntries: [],
    });
    request.mockResolvedValueOnce({ content: JSON.stringify({ worldName: source.worldName, worldEra: summary, gameRules: '', entries: [seeds[0]] }) })
      .mockResolvedValueOnce(coverageReply())
      .mockResolvedValueOnce(dossierReply([dossier(seeds[0].name)]));
    await generateNovelWorld({ novel: source, brief: '补充适合这部作品的背景。', apiSettings, maxTokens: 2000 });
    expect(request).toHaveBeenCalledTimes(3);
    for (const [call] of request.mock.calls) {
      const instructions = call.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
      expect(instructions).not.toMatch(/五位|五个|群像|修炼|宗门|收徒|栖云野|墨家道/);
      expect(instructions).not.toContain(summary);
      const context = call.messages.find((message) => message.role === 'user')?.content as string;
      expect(context).toContain(summary);
    }
  });

  it('uses the existing world for organize mode and permits a blank brief', async () => {
    request.mockResolvedValueOnce({ content: JSON.stringify({ entries: [seeds[0]] }), promptTokens: 11, completionTokens: 17, model: 'world-model' })
      .mockResolvedValueOnce(coverageReply())
      .mockResolvedValueOnce(dossierReply([dossier('潮门')]));
    const result = await generateNovelWorld({ novel: novel(), brief: ' ', mode: 'organize', apiSettings, maxTokens: 1000 });
    expect(result.brief).toContain('现有世界背景');
    expect(result.draft).toEqual({ worldName: '旧沧溟', worldEra: '旧背景', gameRules: '不写系统升级。' });
    expect(request.mock.calls[0]?.[0].messages[1]?.content).toContain('沿用已保存版本');
  });

  it('rejects seed names reserved by disabled entries before deepening', async () => {
    request.mockResolvedValueOnce(planReply([{ type: 'faction', name: '禁港', aliases: [], brief: '擅自归属' }]));
    await expect(generateNovelWorld({ novel: novel(), brief: '规划世界', apiSettings, maxTokens: 1000 })).rejects.toThrow('重复');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('stops before deepening when coverage audit is invalid or cancelled', async () => {
    request.mockResolvedValueOnce(planReply()).mockResolvedValueOnce({ content: JSON.stringify({ entries: [{ type: 'location', name: '缺少 brief', aliases: [], brief: '' }] }) });
    await expect(generateNovelWorld({ novel: novel(), brief: '规划世界', apiSettings, maxTokens: 1000 })).rejects.toThrow('审计结果');
    expect(request).toHaveBeenCalledTimes(2);
    const cancelled = new Error('请求已取消');
    request.mockReset().mockResolvedValueOnce(planReply()).mockRejectedValueOnce(cancelled);
    await expect(generateNovelWorld({ novel: novel(), brief: '规划世界', apiSettings, maxTokens: 1000 })).rejects.toBe(cancelled);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('guards stale snapshots and validates selected entries are ready', () => {
    const source = novel();
    const brief = '规划世界';
    const sourceContext = buildWorldGenerationContext(source, brief);
    const entry = readyEntry('新地点');
    expect(() => prepareWorldGenerationPatch({ novel: novel({ worldEra: '已编辑' }), brief, sourceContext, draft })).toThrow('资料已发生变化');
    expect(() => prepareWorldGenerationPatch({ novel: source, brief, sourceContext, draft, entries: [entry] })).not.toThrow();
    expect(() => prepareWorldGenerationPatch({ novel: source, brief, sourceContext, draft, entries: [{ ...entry, aiSummary: { text: '旧摘要', sourceHash: 'stale' } }] })).toThrow('有效 AI 摘要');
  });

  it('requires a category before requesting or saving archives after all categories were deleted', async () => {
    const source = novel({ loreEntries: [], hiddenLoreCollectionIds: SYSTEM_NOVEL_LORE_COLLECTIONS.map((collection) => collection.id) });
    const brief = '规划世界';
    await expect(generateNovelWorld({ novel: source, brief, apiSettings, maxTokens: 1000 })).rejects.toThrow('新建或恢复一个分类');
    expect(request).not.toHaveBeenCalled();
    const input = { novel: source, brief, sourceContext: buildWorldGenerationContext(source, brief), draft };
    expect(() => prepareWorldGenerationPatch({ ...input, entries: [readyEntry('新地点')] })).toThrow('新建或恢复一个分类');
    expect(prepareWorldGenerationPatch({ ...input, entries: [] })).toEqual(draft);
  });

  it('files new archives in remaining categories without recreating deleted initial categories', () => {
    const category = { id: 'author', name: '旅行记录', description: '', defaultType: 'custom' as const };
    const source = novel({ loreEntries: [], loreCollections: [category], hiddenLoreCollectionIds: SYSTEM_NOVEL_LORE_COLLECTIONS.map((collection) => collection.id) });
    const brief = '规划世界';
    const entry = readyEntry('新地点');
    const patch = prepareWorldGenerationPatch({ novel: source, brief, sourceContext: buildWorldGenerationContext(source, brief), draft, entries: [entry] });
    expect(patch.loreEntries).toEqual([{ ...entry, collectionId: category.id }]);
    expect(patch).not.toHaveProperty('hiddenLoreCollectionIds');
    expect(patch).not.toHaveProperty('loreCollections');
  });

  it('does not overwrite an edited organize world and keeps empty entries out of the patch', () => {
    const source = novel();
    const brief = '整理';
    const sourceContext = buildWorldGenerationContext(source, brief);
    expect(() => prepareWorldGenerationPatch({ novel: novel({ worldEra: '后来编辑' }), brief, sourceContext, draft: { ...draft, worldName: '旧沧溟', worldEra: '旧背景', gameRules: '不写系统升级。' }, mode: 'organize' })).toThrow('资料已发生变化');
    expect(prepareWorldGenerationPatch({ novel: source, brief, sourceContext, draft: { worldName: '旧沧溟', worldEra: '旧背景', gameRules: '不写系统升级。' }, entries: [], mode: 'organize' })).not.toHaveProperty('loreEntries');
    const entry = readyEntry('新地点');
    const patch = prepareWorldGenerationPatch({ novel: source, brief, sourceContext, draft: { worldName: '旧沧溟', worldEra: '旧背景', gameRules: '不写系统升级。' }, entries: [entry], mode: 'organize' });
    expect(patch.loreEntries?.map((item) => item.name)).toEqual(['雾港', '禁港', '新地点']);
  });

  it('propagates upstream cancellation and allows an empty world plan', async () => {
    request.mockResolvedValueOnce(planReply([])).mockResolvedValueOnce(coverageReply());
    await expect(generateNovelWorld({ novel: novel(), brief: '规划世界', apiSettings, maxTokens: 1000 })).resolves.toMatchObject({ entries: [] });
    const cancelled = new Error('请求已取消');
    request.mockReset().mockRejectedValueOnce(cancelled);
    await expect(generateNovelWorld({ novel: novel(), brief: '规划世界', apiSettings, maxTokens: 1000 })).rejects.toBe(cancelled);
  });

  it('validates batch identities for shared JSON repair and preserves an unnamed organize world', async () => {
    request.mockResolvedValueOnce({ content: JSON.stringify({ entries: [seeds[0]] }) })
      .mockResolvedValueOnce(coverageReply())
      .mockResolvedValueOnce(dossierReply([dossier('潮门')]));
    const source = novel({ worldName: '' });
    const generated = await generateNovelWorld({ novel: source, brief: '', mode: 'organize', apiSettings, maxTokens: 2000 });
    const validate = request.mock.calls[2]?.[0].validateJson;
    expect(validate?.({ entries: [dossier('别的地点')] })).toBe(false);
    expect(validate?.({ entries: [dossier('潮门', 'faction')] })).toBe(false);
    expect(validate?.({ entries: [dossier('潮门')] })).toBe(true);
    expect(prepareWorldGenerationPatch({ novel: source, ...generated }).worldName).toBe('');
  });

  it('accepts an edited item dossier without forcing a summary', () => {
    const source = novel();
    const brief = '规划世界';
    const item = { ...readyEntry('潮汐钥'), type: 'item' as const, content: '作者刚刚补写的器物正文。', aiSummary: undefined };
    expect(() => prepareWorldGenerationPatch({ novel: source, brief, sourceContext: buildWorldGenerationContext(source, brief), draft, entries: [item] })).not.toThrow();
  });
});
