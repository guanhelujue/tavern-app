import { describe, expect, it } from 'vitest';

import type { Novel } from '@/types/tavern';
import { auditChapterWithRules, formatOutlineContext, generateNovelOutlineChapterRevision, generateOutline } from './novel-continuation-pipeline';

const apiSettings = { provider: 'openai', model: 'test' } as never;

describe('generateNovelOutlineChapterRevision', () => {
  it('rejects before starting an outline request when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(generateOutline({
      apiSettings, novel: { chapters: [] } as unknown as Novel, nextChapterIndex: 1,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('diagnoses a truncated chapter revision before parsing its fields', async () => {
    const novel = { id:'n1', name:'测试', chapters:[] } as unknown as Novel;
    await expect(generateNovelOutlineChapterRevision({
      novel, outline:{summary:'',volumes:[],chapters:[{ index:1,title:'开端',goal:'交接' }],updatedAt:''},
      chapterIndex:1, instruction:'明确交接时间', apiSettings,
      requestCompletion: async ({maxTokens}) => {
        expect(maxTokens).toBe(3200);
        return {content:'{"index":1',finishReason:'length'};
      },
    })).rejects.toThrow('达到长度上限');
  });

  it('revises a root chapter from the supplied outline without requiring a volume', async () => {
    const novel = { id: 'n1', name: '测试', chapters: [] } as unknown as Novel;
    let prompt = '';
    const result = await generateNovelOutlineChapterRevision({
      novel, outline: { summary: '无卷主线', volumes: [], chapters: [{ index: 4, title: '发现', goal: '找到线索' }], updatedAt: '' },
      chapterIndex: 4, instruction: '强化冲突', apiSettings,
      requestCompletion: async ({ messages }) => {
        prompt = String(messages[1]?.content ?? '');
        return { content: '{"index":4,"title":"发现","goal":"争夺线索"}', promptTokens: 1, completionTokens: 1 };
      },
    });
    expect(prompt).toContain('无卷主线');
    expect(prompt).toContain('本章为无卷章纲');
    expect(result.chapter).toMatchObject({ index: 4, goal: '争夺线索' });
  });

  it('keeps the existing volume-only call compatible and injects its summary', async () => {
    const novel = {
      id: 'n1', name: '测试', chapters: [], outline: {
        summary: '主线方向', volumes: [{ id: 'v1', title: '第一卷', summary: '阶段方向', chapters: [{ index: 1, title: '开端', goal: '建立冲突' }] }], updatedAt: '',
      },
    } as unknown as Novel;
    let prompt = '';
    const result = await generateNovelOutlineChapterRevision({
      novel, volume: novel.outline!.volumes[0], chapterIndex: 1, instruction: '强化冲突', apiSettings,
      requestCompletion: async ({ messages }) => {
        prompt = String(messages[1]?.content ?? '');
        return { content: '{"index":1,"title":"开端","goal":"建立更强冲突"}', promptTokens: 1, completionTokens: 1 };
      },
    });
    expect(prompt).toContain('【全书主线】');
    expect(prompt).toContain('阶段方向');
    expect(result.chapter.goal).toBe('建立更强冲突');
  });
});

describe('auditChapterWithRules', () => {
  it('flags a repeated chapter heading and target length drift', () => {
    const issues = auditChapterWithRules({
      title: '第1章 阴影中的低语',
      targetWords: 100,
      content: `第1章:阴影中的低语\n${'正文内容。'.repeat(30)}`,
    });
    expect(issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'structure', message: expect.stringContaining('重复了章节标题') }),
      expect.objectContaining({ category: 'rhythm', message: expect.stringContaining('偏离本章目标') }),
    ]));
  });

  it('does not apply target-length or title checks when metadata is absent', () => {
    const issues = auditChapterWithRules({ title: '', content: '一段正常正文。' });
    expect(issues.some(issue => issue.message.includes('目标'))).toBe(false);
    expect(issues.some(issue => issue.message.includes('章节标题'))).toBe(false);
  });
});

describe('formatOutlineContext', () => {
  const baseNovel = {
    id: 'n1', name: '测试', worldName: '潮汐城', worldEra: '能力体系：潮汐倒流。',
    worldConflict: '港口议会与内陆商会争夺航道。', worldTone: '克制。', mainPlot: '追查潮汐异常。',
    projectBrief: { firstChapterGoal: '找到第一份航海日志。' }, initialStoryState: '',
    gameRules: '幽灵不可被常人看见。', writingStyle: '短句。', loreEntries: [],
  } as unknown as Novel;

  it('emits one structured world block and suppresses only duplicate world lore', () => {
    const prompt = formatOutlineContext({
      ...baseNovel,
      loreEntries: [
        { id: 'duplicate', type: 'world', name: '潮汐倒流', aliases: [], content: '能力体系：潮汐倒流。', enabled: true, updatedAt: '' },
        { id: 'named', type: 'world', name: '全局规则', aliases: [], content: '能力体系：潮汐倒流。', enabled: true, updatedAt: '' },
        { id: 'new', type: 'world', name: '倒流代价', aliases: [], content: '每次倒流只能持续一刻钟。', enabled: true, updatedAt: '' },
      ],
    } as unknown as Novel, '');
    expect(prompt).not.toContain('当前创作契约');
    expect(prompt.match(/能力体系：潮汐倒流/g)?.length).toBe(2);
    expect(prompt).toContain('全局规则：能力体系：潮汐倒流。');
    expect(prompt).toContain('每次倒流只能持续一刻钟。');
    expect(prompt).toContain('幽灵不可被常人看见。');
  });

  it('keeps facts beyond the emitted background limit and preserves source evidence', () => {
    const prompt = formatOutlineContext({
      ...baseNovel,
      worldEra: `${'前置背景。'.repeat(300)}开篇远征已经结束。能力体系：潮汐倒流。${'群岛退潮。'.repeat(2500)}后段独有事实。`,
      loreEntries: [
        { id: 'late', type: 'world', name: '后段独有事实', aliases: [], content: '后段独有事实。', enabled: true, updatedAt: '' },
        { id: 'evidence', type: 'world', name: '潮汐倒流', aliases: [], content: '能力体系：潮汐倒流。', enabled: true, updatedAt: '', provenance: { kind: 'story-analysis', sourceFactId: 'fact-1', sourceChapter: 2 } },
      ],
    } as unknown as Novel, '');
    expect(prompt).toContain('开篇远征已经结束。');
    expect(prompt).toContain('后段独有事实：后段独有事实。');
    expect(prompt).toContain('潮汐倒流：能力体系：潮汐倒流。');
    expect(prompt).toContain('作者约束：幽灵不可被常人看见。');
  });
});
