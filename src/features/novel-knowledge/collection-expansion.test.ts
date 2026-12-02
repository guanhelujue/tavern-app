import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import { requestCompletionWithUsage } from '@/services/llm';
import { buildLoreSummarySourceHash, normalizeLoreEntry } from '@/utils/novel-lore';
import type { WorldGenerationSource } from './world-generation';
import {
  fleshOutCollectionExpansion,
  CollectionExpansionPartialError,
  planCollectionExpansion,
  type ExpansionPlan,
  type ExpansionSeed,
} from './collection-expansion';
import { buildCollectionExpansionContext, prepareCollectionExpansionPatch } from './collection-expansion-save';

vi.mock('@/services/llm', () => ({ requestCompletionWithUsage: vi.fn() }));

const request = vi.mocked(requestCompletionWithUsage);
const apiSettings = {
  baseUrl: 'https://example.test', apiKey: 'test-key', model: 'world-model', temperature: 0.3,
  maxTokens: 2000, contextWindowMessages: 20, streamingEnabled: true,
  requestTimeoutMs: 1000, requestRetryCount: 0, debugPromptInspectorEnabled: false,
  replyLengthPreset: 'normal', continuationOnTruncation: true,
} as ApiSettings;

function novel(overrides: Partial<WorldGenerationSource> = {}): WorldGenerationSource {
  return {
    id: 'novel-1', name: '海岸线', shortIntro: '一座沿海城市的群像故事。', detailedIntro: '',
    worldName: '现代沿海世界', worldEra: '城市与港口共同发展。', gameRules: '',
    outline: { summary: '', volumes: [], updatedAt: '' }, cast: [], novelStoryAnalysis: undefined,
    loreCollections: [], hiddenLoreCollectionIds: [], loreEntries: [], ...overrides,
  };
}

function seed(name: string, brief = '空间、功能与关系'): ExpansionSeed {
  return { id: `seed-${name}`, type: 'location', name, aliases: [], brief };
}

function planReply(seeds: (Omit<ExpansionSeed, 'id'> & { replaceId?: string })[], groups?: unknown) {
  return { content: JSON.stringify({ seeds, ...(groups ? { groups } : {}) }), promptTokens: 3, completionTokens: 7, model: 'world-model' };
}

function dossier(entry: ExpansionSeed) {
  const base = { type: entry.type, name: entry.name, aliases: entry.aliases, content: `${entry.name}的完整设定。`.repeat(60), aiSummary: `${entry.name}摘要` };
  return base;
}

beforeEach(() => request.mockReset());

describe('collection expansion planning', () => {
  it('carries a targeted revision through planning, deepening and retry without changing sibling instructions', async () => {
    const source = novel();
    const previous: ExpansionPlan = { collectionId: 'atlas-location', brief: '城市扩展', sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '城市扩展'), seeds: [seed('青岚区'), seed('港口')] };
    const revision = '删除主线剧情，只写地理交通与日常生活。';
    request.mockResolvedValueOnce(planReply([{ type: 'location', name: '青岚区', aliases: [], brief: '地理交通', replaceId: 'seed-青岚区' }]));
    const { plan } = await planCollectionExpansion({ novel: source, collectionId: 'atlas-location', brief: '', previous, replaceIds: ['seed-青岚区'], instruction: revision, apiSettings, maxTokens: 2000 });
    request.mockRejectedValueOnce(new Error('No capacity available'));
    await expect(fleshOutCollectionExpansion({ novel: source, plan, selectedIds: ['seed-青岚区'], apiSettings, maxTokens: 2000 })).rejects.toThrow('No capacity');
    request.mockResolvedValueOnce({ content: JSON.stringify({ entries: [dossier(plan.seeds[0])] }), promptTokens: 2, completionTokens: 3 });
    await fleshOutCollectionExpansion({ novel: source, plan, selectedIds: ['seed-青岚区'], apiSettings, maxTokens: 2000 });
    for (const call of request.mock.calls.slice(1)) {
      const payload = JSON.parse(call[0].messages[1].content as string);
      expect(payload.batch[0].revisionDirection).toContain(revision);
      expect(payload.reviewedSeeds[1].revisionDirection).toBeUndefined();
    }
  });

  it('keeps explicit city quotas and named districts while permitting free names for the remaining seats', async () => {
    const seeds = ['市中心区', '发展区', '乡下区', '东港区', '老港区', '临港军事基地', '临港大学', '市人民医院'].map((name) => ({ type: 'location' as const, name, aliases: [], brief: '城市空间与生活功能' }));
    request.mockResolvedValueOnce(planReply(seeds, [{ label: '临港市五个行政区', exactCount: 5, memberNames: seeds.slice(0, 5).map((item) => item.name) }]));
    const result = await planCollectionExpansion({ novel: novel(), collectionId: 'atlas-location', brief: '临港市拥有基础城市构造，包含五个区：市中心区、发展区、乡下区；另设军事基地。请补齐另外两个区和标准城市设施。', apiSettings, maxTokens: 2000 });
    expect(result.plan.seeds.map((item) => item.name)).toEqual(seeds.map((item) => item.name));
    expect(result.plan.groups).toEqual([{ label: '临港市五个行政区', exactCount: 5, memberNames: ['市中心区', '发展区', '乡下区', '东港区', '老港区'] }]);
    expect(result.plan.seeds.find((item) => item.name === '临港军事基地')?.id).toMatch(/^expansion-seed-/);
    const system = request.mock.calls[0]?.[0].messages[0]?.content as string;
    expect(system).toContain('作者明确的数量、成员、层级和名称是硬约束');
    expect(system).toContain('需要补充的新地区要根据当地地貌、历史、产业、文化或传说创造有辨识度的专名');
    expect(system).toContain('保留作者明确给出的名称');
  });

  it('creates five named power seats while retaining a larger unenumerated background population', async () => {
    const names = ['太初宗', '天衡剑宗', '玄霄宫', '万象楼', '长生谷'];
    const seeds = names.map((name) => ({ type: 'location' as const, name, aliases: [], brief: '山门位置与影响范围' }));
    request.mockResolvedValueOnce(planReply(seeds, [{ label: '东胜神州最强五宗', exactCount: 5, memberNames: names }]));
    const result = await planCollectionExpansion({ novel: novel({ worldEra: '东胜神州有数百个宗门。' }), collectionId: 'atlas-location', brief: '东胜神州有数百个宗门，其中最强的有五个宗门。', apiSettings, maxTokens: 2000 });
    expect(result.plan.seeds).toHaveLength(5);
    expect(result.plan.groups?.[0].exactCount).toBe(5);
    expect(result.plan.sourceContext).toContain('数百个宗门');
  });

  it('rejects an exact-count violation before accepting a plan', async () => {
    request.mockResolvedValueOnce(planReply([
      { type: 'location', name: '一', aliases: [], brief: '位置' },
      { type: 'location', name: '二', aliases: [], brief: '位置' },
    ], [{ label: '五宗', exactCount: 5, memberNames: ['一', '二', '三', '四', '五'] }]));
    await expect(planCollectionExpansion({ novel: novel(), collectionId: 'atlas-location', brief: '生成五个宗门。', apiSettings, maxTokens: 2000 })).rejects.toThrow();
  });

  it('rerolls selected seats while retaining unselected seed ids and names', async () => {
    const source = novel();
    const oldPlan: ExpansionPlan = { collectionId: 'atlas-location', brief: '包含三个区', sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '包含三个区'),
      groups: [{ label: '行政区', exactCount: 3, memberNames: ['一区', '二区', '三区'] }], seeds: [seed('一区'), seed('二区'), seed('三区')] };
    request.mockResolvedValueOnce(planReply([{ type: 'location', name: '二区新案', aliases: [], brief: '重设' }]));
    const result = await planCollectionExpansion({ novel: source, collectionId: 'atlas-location', brief: '', instruction: '把选中的第二个区改成沿江新区。', previous: oldPlan, replaceIds: ['seed-二区'], apiSettings, maxTokens: 2000 });
    expect(result.plan.seeds.map((item) => item.name)).toEqual(['一区', '二区新案', '三区']);
    expect(result.plan.groups?.[0].memberNames).toEqual(['一区', '二区新案', '三区']);
    expect(result.plan.brief).toEqual(oldPlan.brief);
    expect(result.plan.seeds.find((item) => item.name === '一区')?.id).toBe('seed-一区');
    expect(result.plan.seeds.find((item) => item.name === '三区')?.id).toBe('seed-三区');
    expect(result.plan.seeds.find((item) => item.name === '二区新案')?.id).toBe('seed-二区');
  });
  it('catches a plausible list that declares four districts even though the author explicitly asked for five', async () => {
    const seeds = ['甲区', '乙区', '丙区', '丁区'].map(name => seed(name));
    request.mockResolvedValueOnce(planReply(seeds, [{ label: '区', exactCount: 4, memberNames: seeds.map(row => row.name) }]));
    await expect(planCollectionExpansion({ novel: novel(), collectionId: 'atlas-location', brief: '临港市包含五个区', apiSettings, maxTokens: 2000 }))
      .rejects.toThrow('5');
  });
});

function ready(name: string, id: string): NovelLoreEntry {
  const entry: NovelLoreEntry = { id, type: 'location', name, aliases: [], content: `${name}旧档案`, enabled: true, updatedAt: '', collectionId: 'atlas-location' };
  return { ...entry, aiSummary: { text: `${name}旧摘要`, sourceHash: buildLoreSummarySourceHash(entry) } };
}

describe('collection expansion deepening', () => {
  it('deepens selected seeds in batches and preserves ids and target collection', async () => {
    const seeds = [seed('市中心区'), seed('发展区'), seed('乡下区'), seed('临港军事基地')];
    const plan: ExpansionPlan = { collectionId: 'atlas-location', brief: '城市扩展', sourceContext: buildCollectionExpansionContext(novel(), 'atlas-location', '城市扩展'), seeds };
    request
      .mockResolvedValueOnce({ content: JSON.stringify({ entries: seeds.slice(0, 3).map(dossier) }), promptTokens: 2, completionTokens: 3, model: 'world-model' })
      .mockResolvedValueOnce({ content: JSON.stringify({ entries: [dossier(seeds[3])] }), promptTokens: 2, completionTokens: 3, model: 'world-model' });
    const result = await fleshOutCollectionExpansion({ novel: novel(), plan, selectedIds: seeds.map((item) => item.id), apiSettings, maxTokens: 2000 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.entries.map((entry) => entry.id)).toEqual(seeds.map((item) => item.id));
    expect(result.entries.every((entry) => entry.collectionId === 'atlas-location')).toBe(true);
  });

  it('rejects a world-category dossier that exactly repeats the saved background', async () => {
    const worldSeed: ExpansionSeed = { id: 'seed-world', type: 'world', name: '时代背景', aliases: [], brief: '全局机制' };
    const plan: ExpansionPlan = {
      collectionId: 'atlas-world', brief: '世界核心扩展',
      sourceContext: buildCollectionExpansionContext(novel(), 'atlas-world', '世界核心扩展'), seeds: [worldSeed],
    };
    request.mockResolvedValueOnce({
      content: JSON.stringify({ entries: [{ type: 'world', name: worldSeed.name, aliases: [], content: novel().worldEra, aiSummary: '背景摘要' }] }),
      promptTokens: 2, completionTokens: 3, model: 'world-model',
    });

    await expect(fleshOutCollectionExpansion({ novel: novel(), plan, selectedIds: [worldSeed.id], apiSettings, maxTokens: 2000 }))
      .rejects.toThrow('全文重复了世界背景或写作约束');
  });

  it('supports cross-category context without changing the target collection', async () => {
    const faction = { ...ready('天衡剑宗', 'faction-1'), type: 'faction' as const, collectionId: 'atlas-faction' };
    const target = seed('天衡剑宗');
    request.mockResolvedValueOnce(planReply([{ type: 'location', name: target.name, aliases: [], brief: '山门所在地点，可引用同名势力' }]));
    const result = await planCollectionExpansion({ novel: novel({ loreEntries: [faction] }), collectionId: 'atlas-location', brief: '为已存在的天衡剑宗补一个山门地点，允许与势力同名。', apiSettings, maxTokens: 2000 });
    expect(result.plan.seeds[0].name).toBe('天衡剑宗');
    expect(result.plan.collectionId).toBe('atlas-location');
  });
});

describe('collection expansion persistence', () => {
  it('continues a reviewed draft over several rounds and saves it after an independent task finishes', async () => {
    const source = novel();
    const base = '临港市的港口生活';
    const dock = seed('潮栈', '粮运码头，作者手动修改过');
    const original: ExpansionPlan = { brief: base, collectionId: 'atlas-location', seeds: [dock],
      sourceContext: buildCollectionExpansionContext(source, 'atlas-location', base) };
    const firstDossier = ready(dock.name, dock.id);
    const args = { novel: source, brief: base, collectionId: original.collectionId, apiSettings, maxTokens: 2000, append: true };
    const colleges = [seed('澄江大学'), seed('蒲帆学院')];
    const group = { label: '两所大学', exactCount: 2, memberNames: colleges.map(row => row.name) };
    request.mockResolvedValueOnce(planReply(colleges, [group]));
    const { plan: next } = await planCollectionExpansion({ ...args, previous: original, reviewedEntries: [firstDossier], instruction: '再加两所大学' });
    expect(next.seeds[0]).toBe(dock);
    expect(next.groups).toEqual([group]);
    expect(JSON.parse(String(request.mock.calls[0][0].messages[1].content)).reviewedDossiers[0].summary).toEqual(firstDossier.aiSummary?.text);
    request.mockResolvedValueOnce(planReply([seed('潮音医院')]));
    const { plan } = await planCollectionExpansion({ ...args, previous: next, instruction: '给学院附近加一家医院' });
    expect(plan.followUps).toEqual(['再加两所大学', '给学院附近加一家医院']);
    expect(plan.groups).toEqual([group]);
    const newSeeds = plan.seeds.slice(1);
    request.mockResolvedValueOnce({ content: JSON.stringify({ entries: newSeeds.map(dossier) }), promptTokens: 1, completionTokens: 2 });
    const concurrent = ready('渡工会馆', 'other-task');
    const current = novel({ loreEntries: [concurrent] });
    const deepened = await fleshOutCollectionExpansion({ ...args, novel: current, plan, selectedIds: newSeeds.map(s => s.id), reviewedEntries: [firstDossier] });
    const payload = JSON.parse(String(request.mock.calls[2][0].messages[1].content));
    expect(payload.batch.map((s: ExpansionSeed) => s.name)).toEqual(newSeeds.map(s => s.name));
    expect(payload.savedLore[0].name).toBe('渡工会馆');
    const patch = prepareCollectionExpansionPatch({ novel: current, plan, entries: [firstDossier, ...deepened.entries] });
    expect(patch.loreEntries.map(row => row.name)).toEqual(['渡工会馆', '潮栈', '澄江大学', '蒲帆学院', '潮音医院']);
    expect(patch.loreEntries[0]).toBe(concurrent);
    expect(patch.loreEntries[1].content).toBe(firstDossier.content);
    expect(patch.loreEntries[2].expansionOrigin?.brief).toContain('给学院附近加一家医院');
  });

  it('rejects a duplicate draft alias, an empty instruction and a reopened quota filled with existing seats', async () => {
    const source = novel();
    const old = { ...seed('潮栈'), aliases: ['旧码头'] };
    const base = '码头';
    const previous = { collectionId: 'atlas-location', brief: base, seeds: [old], sourceContext: buildCollectionExpansionContext(source, 'atlas-location', base) };
    const args = { novel: source, brief: base, previous, collectionId: previous.collectionId, apiSettings, maxTokens: 1000, append: true };
    await expect(planCollectionExpansion({ ...args, instruction: ' ' })).rejects.toThrow('补充要求');
    request.mockResolvedValueOnce(planReply([seed('旧码头')]));
    await expect(planCollectionExpansion({ ...args, instruction: '补一个港口' })).rejects.toThrow('冲突');
    request.mockResolvedValueOnce(planReply([seed('巡潮站')], [{ label: '港口', exactCount: 2, memberNames: ['潮栈', '巡潮站'] }]));
    await expect(planCollectionExpansion({ ...args, instruction: '再加两个港口' })).rejects.toThrow('2');
    expect(previous.seeds).toEqual([old]);
  });

  it('restores a saved batch, rewrites one slot, and retains sibling records and the original brief', async () => {
    const brief = '临港市包含五个区。';
    const names = ['市中心区', '发展区', '乡下区', '东港区', '老港区'];
    const seeds = names.map(name => seed(name));
    const source = novel();
    const plan = { seeds, collectionId: 'atlas-location', brief, sourceContext: buildCollectionExpansionContext(source, 'atlas-location', brief) };
    const first = prepareCollectionExpansionPatch({ novel: source, plan, entries: seeds.map(row => ready(row.name, row.id)) });
    const saved = first.loreEntries.map((row, i) => normalizeLoreEntry(JSON.parse(JSON.stringify(row)), i));
    expect(new Set(saved.map(row => row.expansionOrigin?.batchId)).size).toBe(1);
    saved[4].enabled = false;
    const latest = novel({ loreEntries: saved });
    request.mockResolvedValueOnce(planReply([seed('南堤区', '重做第五区')]));
    const replacement = await planCollectionExpansion({ novel: latest, collectionId: 'atlas-location',
      brief, instruction: '把老港区改成南堤区', existingTargets: [saved[4]], apiSettings, maxTokens: 2000 });
    request.mockResolvedValueOnce({ content: JSON.stringify({ entries: [dossier(replacement.plan.seeds[0])] }) });
    const { entries } = await fleshOutCollectionExpansion({ novel: latest, plan: replacement.plan, selectedIds: [saved[4].id], apiSettings, maxTokens: 2000 });
    const patch = prepareCollectionExpansionPatch({ novel: latest, plan: replacement.plan, entries, existingTargets: [saved[4]] });
    expect(patch.loreEntries.map(row => row.name)).toEqual([...names.slice(0, 4), '南堤区']);
    expect(patch.loreEntries[0]).toBe(saved[0]);
    expect(patch.loreEntries[4]).toMatchObject({ id: saved[4].id, enabled: false, expansionOrigin: saved[4].expansionOrigin });
  });

  it('matches an entire replacement batch by slot even when the model returns results in reverse order', async () => {
    const old = [ready('甲宗', 'a'), ready('乙宗', 'b')];
    const source = novel({ loreEntries: old });
    request.mockResolvedValueOnce(planReply([{ ...seed('新乙宗'), replaceId: 'b' }, { ...seed('新甲宗'), replaceId: 'a' }]));
    const { plan } = await planCollectionExpansion({ novel: source, collectionId: 'atlas-location', brief: '重做两座山门',
      existingTargets: old, apiSettings, maxTokens: 2000 });
    expect(plan.seeds.map(row => [row.id, row.name])).toEqual([['a', '新甲宗'], ['b', '新乙宗']]);
  });

  it('allows the same location name in another collection and rejects alias collisions in the current one', async () => {
    const source = novel({ loreEntries: [{ ...ready('临港大学', 'other'), collectionId: 'atlas-custom' }, ready('市图书馆', 'library')] });
    request.mockResolvedValueOnce(planReply([seed('临港大学')]));
    const args = { novel: source, collectionId: 'atlas-location', brief: '扩展公共设施', apiSettings, maxTokens: 2000 };
    await expect(planCollectionExpansion(args)).resolves.toBeDefined();
    request.mockResolvedValueOnce(planReply([{ ...seed('港口文库'), aliases: ['市图书馆'] }]));
    await expect(planCollectionExpansion(args)).rejects.toThrow();
  });
  it('saves only the selected collection, preserves ids and attached records, and records origin', () => {
    const old = ready('旧港区', 'loc-1');
    const other = { ...ready('天衡剑宗', 'fac-1'), type: 'faction' as const, collectionId: 'atlas-faction' };
    const source = novel({ loreEntries: [old, other] });
    const plan: ExpansionPlan = {
      collectionId: 'atlas-location', brief: '扩展临港市',
      sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '扩展临港市'),
      seeds: [{ id: 'loc-1', type: 'location', name: '旧港新区', aliases: [], brief: '港口发展区' }],
    };
    const generated = { ...old, name: '旧港新区', content: '新的档案内容', aiSummary: { text: '新的摘要', sourceHash: '' }, collectionId: 'atlas-location' };
    generated.aiSummary.sourceHash = buildLoreSummarySourceHash(generated);
    const patch = prepareCollectionExpansionPatch({ novel: source, plan, entries: [generated], existingTargets: [old] });
    expect(patch.loreEntries).toHaveLength(2);
    expect(patch.loreEntries[0].id).toBe('loc-1');
    expect(patch.loreEntries[1]).toBe(other);
    expect(patch.loreEntries[0].expansionOrigin?.brief).toBe('扩展临港市');
    expect(patch.loreEntries[0].collectionId).toBe('atlas-location');
  });

  it('rejects a changed target snapshot and a stale world base', () => {
    const old = ready('旧港区', 'loc-1');
    const source = novel({ loreEntries: [old] });
    const plan: ExpansionPlan = {
      collectionId: 'atlas-location', brief: '扩展临港市',
      sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '扩展临港市'),
      seeds: [{ id: 'loc-1', type: 'location', name: '旧港新区', aliases: [], brief: '港口发展区' }],
    };
    const generated = { ...old, name: '旧港新区', aiSummary: { text: '摘要', sourceHash: '' } };
    generated.aiSummary.sourceHash = buildLoreSummarySourceHash(generated);
    expect(() => prepareCollectionExpansionPatch({ novel: source, plan, entries: [generated], existingTargets: [{ ...old, content: '用户刚刚改过' }] })).toThrow('选中的词条已变化');
    expect(() => prepareCollectionExpansionPatch({ novel: { ...source, worldEra: '全新世界背景' }, plan, entries: [generated], existingTargets: [old] })).toThrow('作品设定已变化');
  });

  it('scopes name collisions to the target collection', () => {
    const faction = { ...ready('天衡剑宗', 'fac-1'), type: 'faction' as const, collectionId: 'atlas-faction' };
    const source = novel({ loreEntries: [faction] });
    const plan: ExpansionPlan = {
      collectionId: 'atlas-location', brief: '补充山门地点',
      sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '补充山门地点'),
      seeds: [{ id: 'loc-new', type: 'location', name: '天衡剑宗', aliases: [], brief: '山门地点' }],
    };
    const entry = { ...ready('天衡剑宗', 'loc-new'), content: '山门地点档案', collectionId: 'atlas-location' };
    entry.aiSummary = { text: '山门摘要', sourceHash: buildLoreSummarySourceHash(entry) };
    expect(() => prepareCollectionExpansionPatch({ novel: source, plan, entries: [entry] })).not.toThrow();
  });

  it('accepts edited item dossiers without requiring an AI summary', () => {
    const source = novel();
    const plan: ExpansionPlan = {
      collectionId: 'atlas-location', brief: '补充器物',
      sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '补充器物'),
      seeds: [{ id: 'item-new', type: 'item', name: '潮汐钥', aliases: [], brief: '开门器物' }],
    };
    const item = { ...ready('潮汐钥', 'item-new'), type: 'item' as const, content: '一把可开启潮门的钥匙。', collectionId: 'atlas-location', aiSummary: undefined };
    expect(() => prepareCollectionExpansionPatch({ novel: source, plan, entries: [item] })).not.toThrow();
  });

  it('remaps partial deepening results to seed ids so they can be adopted after retry', async () => {
    const source = novel();
    const seeds = ['甲', '乙', '丙', '丁'].map((name, index) => ({ id: `seed-${index}`, type: 'location' as const, name, aliases: [], brief: '档案' }));
    const plan: ExpansionPlan = { collectionId: 'atlas-location', brief: '扩展地点', sourceContext: buildCollectionExpansionContext(source, 'atlas-location', '扩展地点'), seeds };
    request.mockReset().mockResolvedValueOnce({ content: JSON.stringify({ entries: seeds.slice(0, 3).map(seed => ({ type: seed.type, name: seed.name, aliases: [`${seed.name}别名`], content: `${seed.name}正文`, aiSummary: `${seed.name}摘要` })) }), completionTokens: 3, promptTokens: 1, model: 'test' }).mockRejectedValueOnce(new Error('第二批失败'));
    try {
      await fleshOutCollectionExpansion({ novel: source, plan, selectedIds: seeds.map(seed => seed.id), apiSettings, maxTokens: 100 });
      throw new Error('expected partial failure');
    } catch (error) {
      expect(error).toBeInstanceOf(CollectionExpansionPartialError);
      const partial = error as CollectionExpansionPartialError;
      expect(partial.completedEntries.every(entry => entry.id.startsWith('seed-'))).toBe(true);
      expect(partial.completedEntries.every(entry => entry.collectionId === 'atlas-location')).toBe(true);
    }
  });
});
