import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import { requestCompletionWithUsage } from './llm';
import { extractNovelLocationsFromBackground } from './novel-create-ai';

vi.mock('./llm', () => ({ requestCompletionWithUsage: vi.fn(), requestPlainCompletion: vi.fn() }));

const apiSettings = { temperature: 0.4, maxTokens: 2000 } as ApiSettings;
const reply = (value: unknown) => ({ content: JSON.stringify(value), promptTokens: 3, completionTokens: 5 });
const existing = (patch: Partial<NovelLoreEntry>): NovelLoreEntry => ({
  id: 'old', type: 'location', name: '雾港', aliases: ['海雾港'], content: '北岸的贸易港。',
  enabled: true, updatedAt: '', ...patch,
});

beforeEach(() => vi.mocked(requestCompletionWithUsage).mockReset());

describe('extractNovelLocationsFromBackground', () => {
  it('extracts only named locations that occur in the supplied background', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({ entries: [
      { type: 'location', name: '断潮湾', aliases: ['湾口'], content: '位于沧溟北岸的潮汐海湾。' },
    ] }));
    const result = await extractNovelLocationsFromBackground({
      apiSettings, novelName: '潮汐录', worldName: '沧溟',
      background: '断潮湾位于沧溟北岸，湾口常年雾重。',
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ type: 'location', name: '断潮湾', aliases: ['湾口'] });
    expect(request.mock.calls[0]?.[0].messages[1].content).toContain('唯一地点来源');
  });

  it('keeps all aliases in the passage and forwards cancellation to the model', async () => {
    const signal = new AbortController().signal;
    const aliases = ['甲港', '乙港', '丙港', '丁港'];
    vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({ entries: [
      { type: 'location', name: '雾港', aliases, content: '一港多名' },
    ] }));
    const entries = await extractNovelLocationsFromBackground({ apiSettings, novelName: '港', background: '雾港又称' + aliases.join('、'), signal });
    expect(entries[0].aliases).toEqual(aliases);
    expect(vi.mocked(requestCompletionWithUsage).mock.calls[0][0].signal).toBe(signal);
  });

  it('allows an explicit empty extraction when no new location exists', async () => {
    vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({ entries: [] }));
    await expect(extractNovelLocationsFromBackground({
      apiSettings, novelName: '测试', background: '这里没有明确的地理名称。',
    })).resolves.toEqual([]);
  });

  it('rejects blank background before making a request', async () => {
    await expect(extractNovelLocationsFromBackground({
      apiSettings, novelName: '测试', background: '  ',
    })).rejects.toThrow('请先填写');
    expect(requestCompletionWithUsage).not.toHaveBeenCalled();
  });

  it('rejects invented names, non-location rows, and aliases absent from the background', async () => {
    vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({ entries: [
      { type: 'faction', name: '赤潮商会', aliases: [], content: '组织。' },
    ] })).mockResolvedValueOnce(reply({ entries: [
      { type: 'location', name: '不存在之城', aliases: [], content: '凭空添加。' },
    ] }));
    await expect(extractNovelLocationsFromBackground({
      apiSettings, novelName: '测试', background: '北境只有一条河。',
    })).rejects.toThrow();

    vi.mocked(requestCompletionWithUsage).mockReset();
    vi.mocked(requestCompletionWithUsage)
      .mockResolvedValueOnce(reply({ entries: [
        { type: 'location', name: '北境', aliases: ['南方'], content: '北境。' },
      ] }))
      .mockResolvedValueOnce(reply({ entries: [
        { type: 'location', name: '北境', aliases: ['南方'], content: '北境。' },
      ] }));
    await expect(extractNovelLocationsFromBackground({
      apiSettings, novelName: '测试', background: '北境只有一条河。',
    })).rejects.toThrow('名称或别名未在世界背景中明确出现');
  });

  it('drops collisions by existing name or alias and preserves complete content', async () => {
    const long = '长'.repeat(240);
    vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({ entries: [
      { type: 'location', name: '雾港', aliases: [], content: '重复。' },
      { type: 'location', name: '新城', aliases: ['新城'], content: long },
    ] }));
    const result = await extractNovelLocationsFromBackground({
      apiSettings, novelName: '测试', background: '雾港与新城相邻。', existingEntries: [existing({})],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('新城');
    expect(result[0]?.content).toHaveLength(240);
  });

  it('repairs one invalid response through the shared completion wrapper', async () => {
    const request = vi.mocked(requestCompletionWithUsage)
      .mockResolvedValueOnce(reply({ nope: true }))
      .mockResolvedValueOnce(reply({ entries: [{ type: 'location', name: '潮城', content: '临海城。' }] }));
    await expect(extractNovelLocationsFromBackground({
      apiSettings, novelName: '测试', background: '潮城临海。',
    })).resolves.toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
