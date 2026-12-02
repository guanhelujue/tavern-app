import { describe, expect, it } from 'vitest';
import { assertWritingContextBudget, estimateWritingTokens, selectChapterContinuity, fitWritingHistory } from './novel-writing-budget';
import type { NovelChapter } from '@/types/tavern';

describe('novel writing budget', () => {
  const chapter = (content: string): NovelChapter => ({ id: 'c', index: 1, title: '上一章', summary: '', goal: '', content, status: 'final', createdAt: '', updatedAt: '' });

  it('selects the last scene even when the entire chapter fits, retaining the original line endings', () => {
    const original = chapter('码头上，船只已经离开。\r\n\r\n* * *\r\n守卫问来者的姓名。\r\n“我姓杨。”\r\n\r\n***\r\n');
    expect(selectChapterContinuity(original, 1000)?.content).toBe('守卫问来者的姓名。\r\n“我姓杨。”');
    const headed = chapter('旧场景。\n# 城门\n地点：城楼\n大门落锁。');
    expect(selectChapterContinuity(headed, 1000)?.content).toBe('# 城门\n地点：城楼\n大门落锁。');
  });

  it('keeps the whole unmarked scene, including dialogue and ordinary paragraph breaks', () => {
    const entire = chapter('甲打断了他。\n———等一下！\n\n乙把刚才的话重新说了一遍。');
    expect(selectChapterContinuity(entire, 1000)).toBe(entire);
    expect(selectChapterContinuity(chapter('---\n\n***'), 100)).toBeNull();
  });

  it('recognizes an explicit time jump in narration and keeps a time reference in dialogue', () => {
    const opening = '守门人收回通行证。\n“第二天，你还会来吗？”';
    expect(selectChapterContinuity(chapter(opening), 1000)?.content).toBe(opening);
    const next = '翌日清晨，空船驶进港口。';
    expect(selectChapterContinuity(chapter(opening + '\n\n' + next), 1000)?.content).toBe(next);
  });

  it('takes whole paragraphs within the ceiling, and the ending of a single oversized paragraph', () => {
    const original = chapter('在塔顶等了一夜。\n灯亮了。\n他转过身。');
    expect(selectChapterContinuity(original, 12)?.content).toBe('灯亮了。\n他转过身。');
    expect(selectChapterContinuity(original, 100, true)?.content).toBe('他转过身。');
    const long = chapter('单段正文'.repeat(100) + '终于靠岸。');
    expect(selectChapterContinuity(long, 30, true)?.content).toBe(long.content.slice(-30));
    expect(selectChapterContinuity(long, 0)).toBeNull();
  });

  it('fits an earlier connected scene around the complete latest passage and the required prompt', () => {
    const earlier = chapter('无关开头' + '甲'.repeat(1600) + '\n' + '旧场景末段' + '乙'.repeat(700));
    const last = chapter('最新场景' + '丙'.repeat(1500));
    const [message] = fitWritingHistory([earlier, last], { contextWindowTokens: 4096, maxTokens: 512 },
      (prior) => [{ content: prior.map(item => item.content).join('\n') + '作者要求'.repeat(30) }]);
    expect(message.content).toContain(last.content);
    expect(message.content).toContain('旧场景末段');
    expect(message.content).not.toContain('无关开头');
    expect(message.content).toContain('作者要求'.repeat(30));
  });

  it('uses a conservative mixed-language token estimate', () => {
    expect(estimateWritingTokens([{ content: '港口调查' }, { content: 'plain text' }])).toBeGreaterThan(4);
  });

  it('fails explicitly when the complete request exceeds the provider budget', () => {
    expect(() => assertWritingContextBudget(
      [{ content: '字'.repeat(10_000) }],
      { contextWindowTokens: 4096, maxTokens: 2048 },
    )).toThrow(/超过当前模型可用输入预算/);
  });
});
