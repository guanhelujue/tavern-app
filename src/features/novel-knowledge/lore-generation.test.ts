import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requestCompletionWithUsage } from '@/services/llm';
import type { ApiSettings, NovelCastCharacter, NovelLoreEntry } from '@/types/tavern';
import { getLoreSummaryStatus } from '@/utils/novel-lore';
import {
  generateLoreDossier,
  generateLoreSummary,
  type LoreGenerationSource,
} from './lore-generation';

vi.mock('@/services/llm', () => ({ requestCompletionWithUsage: vi.fn() }));

const request = vi.mocked(requestCompletionWithUsage);
const apiSettings = { model: 'lore-model', baseUrl: 'https://example.test', apiKey: 'test-key' } as ApiSettings;

const hero: NovelCastCharacter = {
  id: 'hero', name: '沈砚', aliases: ['阿砚'], profession: '海图师', age: '', gender: '', height: '', weight: '',
  affiliation: '雾港', appearance: '', personality: '', speechStyle: '', background: '寻找失踪的妹妹。',
};

const current: NovelLoreEntry = {
  id: 'lore-1', type: 'location', name: '雾港', aliases: ['海雾港'], content: '北岸贸易港的完整档案。',
  enabled: true, updatedAt: '',
};

function novel(overrides: Partial<LoreGenerationSource> = {}): LoreGenerationSource {
  return {
    name: '潮汐录', worldName: '旧沧溟', worldEra: '潮汐倒流的时代', gameRules: '潮汐钟决定航道',
    outline: { summary: '沈砚追查被篡改的海图。', volumes: [], updatedAt: '' },
    cast: [hero, { ...hero, id: 'irrelevant', name: '白棠', aliases: [], affiliation: '内陆城', background: '不相关人物。' }],
    novelStoryAnalysis: undefined, loreEntries: [current], ...overrides,
  };
}

const dossierReply = (overrides: Record<string, unknown> = {}) => ({
  content: JSON.stringify({
    type: 'location', name: '雾港', aliases: ['海雾港'], content: '完整档案。'.repeat(100), aiSummary: '港口摘要。', ...overrides,
  }), promptTokens: 11, completionTokens: 17, model: 'lore-model',
});

beforeEach(() => request.mockReset());

describe('lore generation', () => {
  it('preserves a dossier longer than 200 characters and sends only scoped source context', async () => {
    request.mockResolvedValueOnce(dossierReply());
    const source = { ...novel({ loreEntries: [current, { ...current, id: 'other', name: '港口公约', enabled: false, content: '关闭正文匹配的作者档案仍约束世界设定。' }, { ...current, id: 'stale', name: '过期公约', stale: true }] }), chapters: [{ content: '无关章节正文' }], session: '不应进入提示词' } as LoreGenerationSource & Record<string, unknown>;
    const result = await generateLoreDossier({ novel: source, current, brief: '围绕沈砚深化雾港', apiSettings, maxTokens: 3000 });
    const prompt = request.mock.calls[0]?.[0].messages[1]?.content as string;

    expect(result.entry.content).toBe('完整档案。'.repeat(100));
    expect(result.entry.content.length).toBeGreaterThan(200);
    expect(prompt).toContain('旧沧溟');
    expect(prompt).toContain('潮汐倒流的时代');
    expect(prompt).toContain('沈砚');
    expect(prompt).toContain('海图师');
    expect(prompt).toContain('沈砚追查被篡改的海图');
    expect(prompt).not.toContain('白棠');
    expect(prompt).not.toContain('无关章节正文');
    expect(prompt).not.toContain('不应进入提示词');
    expect(prompt).toContain('关闭正文匹配的作者档案仍约束世界设定');
    expect(prompt).not.toContain('过期公约');
  });

  it.each([
    ['malformed', '{}'],
    ['overlong', JSON.stringify({ summary: '超长摘要'.repeat(151) })],
  ])('rejects %s summaries without truncating them', async (_label, content) => {
    request.mockResolvedValueOnce({ content });
    await expect(generateLoreSummary({ entry: current, apiSettings })).rejects.toThrow();
    if (_label === 'overlong') expect(content.length).toBeGreaterThan(600);
  });

  it('uses the selected custom category as context without changing the entry semantic type', async () => {
    const collection = { id: 'author-category', name: '航行工具', description: '航海使用的测绘与导航装置', defaultType: 'custom' as const };
    const item = { ...current, type: 'item' as const, collectionId: collection.id };
    request.mockResolvedValueOnce(dossierReply({ type: 'item' }));
    const result = await generateLoreDossier({ novel: novel({ loreCollections: [collection] }), current: item, brief: '', apiSettings, maxTokens: 3000 });
    const payload = JSON.parse(request.mock.calls[0][0].messages[1].content as string);

    expect(payload.collection).toEqual({ name: collection.name, description: collection.description });
    expect(payload.type).toBe('item');
    expect(result.entry.type).toBe('item');
    expect(result.entry.collectionId).toBe(collection.id);
    expect(getLoreSummaryStatus(result.entry)).toBe('ready');
  });

  it.each([
    ['name', { name: '别的港口' }],
    ['type', { type: 'faction' }],
  ])('rejects %s identity drift', async (_label, drift) => {
    request.mockResolvedValueOnce(dossierReply(drift));
    await expect(generateLoreDossier({ novel: novel(), current, brief: '深化档案', apiSettings, maxTokens: 1000 })).rejects.toThrow();
  });

  it('rejects explicit world deepening when the dossier is exactly the saved background', async () => {
    const worldEntry: NovelLoreEntry = {
      ...current, type: 'world', name: '潮汐历法', content: '旧机制档案',
    };
    request.mockResolvedValueOnce(dossierReply({
      type: 'world', name: worldEntry.name, aliases: [], content: novel().worldEra, aiSummary: '背景摘要',
    }));

    await expect(generateLoreDossier({ novel: novel(), current: worldEntry, brief: '深化潮汐历法', apiSettings, maxTokens: 1000 }))
      .rejects.toThrow('全文重复了世界背景或写作约束');
  });

  it('uses only the current dossier for summary extraction and returns a freshness-bound hash', async () => {
    request.mockResolvedValueOnce({ content: JSON.stringify({ summary: '当前档案摘要。' }), promptTokens: 3, completionTokens: 4 });
    const result = await generateLoreSummary({ entry: current, apiSettings, signal: undefined });
    const prompt = request.mock.calls[0]?.[0].messages[1]?.content as string;

    expect(prompt).toContain(current.name);
    expect(prompt).toContain(current.content);
    expect(prompt).not.toContain('旧沧溟');
    expect(prompt).not.toContain('潮汐倒流');
    expect(prompt).not.toContain('沈砚');
    expect(getLoreSummaryStatus({ ...current, aiSummary: result.aiSummary })).toBe('ready');
    expect(getLoreSummaryStatus({ ...current, content: `${current.content}发生变化`, aiSummary: result.aiSummary })).toBe('stale');
  });

  it('propagates service failures and cancellation through the shared request path', async () => {
    const failure = new Error('上游服务失败');
    request.mockRejectedValueOnce(failure);
    await expect(generateLoreDossier({ novel: novel(), current, brief: '深化档案', apiSettings, maxTokens: 1000 })).rejects.toBe(failure);

    const cancelled = new Error('请求已取消');
    request.mockRejectedValueOnce(cancelled);
    const controller = new AbortController();
    controller.abort();
    await expect(generateLoreSummary({ entry: current, apiSettings, signal: controller.signal })).rejects.toBe(cancelled);
  });
});
