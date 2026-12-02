import { describe, expect, it } from 'vitest';

import type { Novel } from '@/types/tavern';
import { buildNovelOutlineChapterGuidance, resolveNovelOutlineRuntime } from './novel-outline-runtime';

const novel = (outline: Novel['outline']): Novel => ({
  id: 'n1', name: '测试小说', chapters: [], outline, continuationSettings: { targetWords: 2000 },
} as unknown as Novel);

describe('novel outline runtime prompts', () => {
  it('supports a root chapter without inventing a volume and does not force completion at the last plan', () => {
    const runtime = resolveNovelOutlineRuntime(novel({
      summary: '主线方向',
      chapters: [{ index: 1, title: '独立章', goal: '建立冲突', targetWords: 10000, characterChange: '关系改变', foreshadowing: '留下线索', endingHook: '转入下一场景', sceneEnd: true }],
      volumes: [],
      updatedAt: '',
    } as Novel['outline'] & { chapters: { index: number; title: string; goal: string }[] }), '第1章');
    const guidance = buildNovelOutlineChapterGuidance(runtime);
    expect(guidance).toContain('本章目标：建立冲突');
    expect(runtime?.targetWords).toBe(10000);
    expect(guidance).toContain('人物变化：关系改变');
    expect(guidance).toContain('本章线索：留下线索');
    expect(guidance).toContain('章末衔接：转入下一场景');
    expect(guidance).toContain('本章在当前场景自然收束');
    expect(guidance).not.toContain('所属卷：');
    expect(guidance).toContain('本章可以分多次回复完成');
  });

  it('injects the real volume synopsis as a stage direction', () => {
    const runtime = resolveNovelOutlineRuntime(novel({
      summary: '主线方向',
      volumes: [{ id: 'v1', title: '第一卷', summary: '查明钟声来源', tone: '轻快', chapters: [{ index: 1, title: '入学', goal: '进入校园' }] }],
      updatedAt: '',
    }), '第1章');
    const guidance = buildNovelOutlineChapterGuidance(runtime);
    expect(guidance).toContain('所属卷：第一卷');
    expect(guidance).toContain('本卷方向仅作背景');
    expect(guidance).toContain('本轮不要求完成整章或整卷');
  });
});
