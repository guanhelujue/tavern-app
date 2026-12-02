import { describe, expect, it, vi } from 'vitest';
import { deepenLoreSeeds } from './lore-deepening';

const request = vi.fn();
vi.mock('@/services/llm', () => ({ requestCompletionWithUsage: (...args: unknown[]) => request(...args) }));

const seed = (name: string) => ({ id: name, type: 'location' as const, name, aliases: [], brief: '档案' });
const reply = (...names: string[]) => ({ content: JSON.stringify({ entries: names.map(name => ({ type: 'location', name, aliases: [], content: `${name}正文`, aiSummary: `${name}摘要` })) }), completionTokens: 3, promptTokens: 2, model: 'test' });

describe('deepenLoreSeeds partial batches', () => {
  it('preserves the first completed batch when the second batch fails', async () => {
    request.mockReset().mockResolvedValueOnce(reply('甲', '乙', '丙')).mockRejectedValueOnce(new Error('第二批失败'));
    const promise = deepenLoreSeeds({ seeds: [seed('甲'), seed('乙'), seed('丙'), seed('丁')], existing: [], apiSettings: {} as never, maxTokens: 100, purpose: 'test', request: 'test', userContext: {} });
    await expect(promise).rejects.toMatchObject({ message: '第二批失败', completedEntries: [{ name: '甲' }, { name: '乙' }, { name: '丙' }], completedUsage: { completionTokens: 3 } });
  });

  it('preserves completed usage and entries when the next batch is aborted', async () => {
    const controller = new AbortController();
    request.mockReset().mockResolvedValueOnce(reply('甲', '乙', '丙')).mockRejectedValueOnce(new Error('请求已取消'));
    const promise = deepenLoreSeeds({ seeds: [seed('甲'), seed('乙'), seed('丙'), seed('丁')], existing: [], apiSettings: {} as never, maxTokens: 100, purpose: 'test', request: 'test', signal: controller.signal, userContext: {} });
    await expect(promise).rejects.toMatchObject({ completedEntries: [{ name: '甲' }, { name: '乙' }, { name: '丙' }], completedUsage: { completionTokens: 3 } });
  });
});
