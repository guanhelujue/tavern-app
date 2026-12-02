import { describe, expect, it } from 'vitest';
import { generateNovelChapterSchemes } from '@/services/novel-chapter-schemes';
import type { ApiSettings, Novel } from '@/types/tavern';

const settings: ApiSettings = {
  baseUrl: 'https://example.test', apiKey: 'test', model: 'test-model', temperature: .4,
  maxTokens: 6000, contextWindowMessages: 20, streamingEnabled: false,
  requestTimeoutMs: 1000, requestRetryCount: 0, debugPromptInspectorEnabled: false,
  replyLengthPreset: 'long', continuationOnTruncation: false,
};

const novel = {
  id: 'n1', name: '测试作品', playerName: '', playerPersona: '', playerMotive: '',
  cast: [], outline: {
    summary: '主线方向', updatedAt: '2026-01-01T00:00:00.000Z', volumes: [{
      id: 'v1', title: '第一卷', summary: '两段人生在多年后再次交汇。', chapters: [
        { index: 1, title: '开端', goal: '建立人物关系', sceneEnd: true },
        { index: 2, title: '转折', goal: '进入下一阶段', sceneEnd: false },
        { index: 3, title: '收束', goal: '留下新的选择', sceneEnd: true },
      ],
    }],
  },
} as unknown as Novel;

function response(title: string, start: string) {
  return { content: JSON.stringify({ title, summary: `${title}的完整走向`, additions: `${title}补充人物经历与转场`, chapters: [
    { title: `${start}·一`, goal: `${start}中在明确事件之外展开一个具体经历，并改变人物状态。` },
    { title: `${start}·二`, goal: `${start}产生后果，推进到边界处。`, endingHook: '衔接下一阶段', sceneEnd: true },
  ] }), promptTokens: 10, completionTokens: 20 };
}

describe('generateNovelChapterSchemes', () => {
  it('generates exactly three materially distinct schemes and keeps soft count in prompt', async () => {
    const calls: string[] = [];
    const result = await generateNovelChapterSchemes({
      novel, outline: novel.outline!, volumeId: 'v1', approximateChapterCount: 20, wordsPerChapter: 2500,
      contentBans: { gore: true },
      requestCompletion: async ({ messages }) => { calls.push(messages.map((message) => message.content).join('\n')); return response(`方案${calls.length}`, `经历${calls.length}`); },
      apiSettings: settings,
    });
    expect(result.schemes).toHaveLength(3);
    expect(new Set(result.schemes.map((item) => item.title)).size).toBe(3);
    expect(result.tokens).toBe(90);
    expect(calls[0]).toContain('约20章');
    expect(calls[0]).toContain('不是硬性字数');
    expect(calls[1]).toContain('必须与前面方案');
    expect(calls.every(prompt => !prompt.includes('禁止详细血腥'))).toBe(true);
    expect(calls[0]).not.toContain('禁止 NTR');
  });

  it('marks local replacement and preserves non-selected chapters as read-only context', async () => {
    let prompt = '';
    let call = 0;
    await generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', targetChapterIndexes: [2],
      requestCompletion: async ({ messages }) => { prompt = messages[0].content; call += 1; return response(`替代方案${call}`, `局部${call}`); }, apiSettings: settings });
    expect(prompt).toContain('只能替换连续章节 2');
    expect(prompt).toContain('第1章《开端》');
    expect(prompt).toContain('【只读】 第1章');
    expect(prompt).toContain('【可重拟】 第2章');
  });

  it('supports insertion boundary and rejects invalid or non-contiguous scopes', async () => {
    let prompt = '';
    let call = 0;
    await generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', insertAfterIndex: 1,
      requestCompletion: async ({ messages }) => { prompt = messages[0].content; call += 1; return response(`插入方案${call}`, `过渡${call}`); }, apiSettings: settings });
    expect(prompt).toContain('只能在第1章之后');
    await expect(generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', insertAfterIndex: 99, requestCompletion: async () => response('x', 'x'), apiSettings: settings })).rejects.toThrow('插入位置不存在');
    await expect(generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', targetChapterIndexes: [1, 3], requestCompletion: async () => response('x', 'x'), apiSettings: settings })).rejects.toThrow('连续章节');
  });

  it('rejects malformed, incomplete, and duplicate candidates explicitly', async () => {
    await expect(generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', requestCompletion: async () => ({ content: 'bad' }), apiSettings: settings })).rejects.toThrow('有效 JSON');
    await expect(generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', requestCompletion: async () => ({ content: JSON.stringify({ title: 'x', summary: 'y', additions: '', chapters: [] }) }), apiSettings: settings })).rejects.toThrow('缺少');
    await expect(generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', requestCompletion: async () => response('同一方案', '相同'), apiSettings: settings })).rejects.toThrow('重复');
  });

  it('rejects a truncated candidate even when its JSON happens to be valid', async () => {
    await expect(generateNovelChapterSchemes({ novel, outline: novel.outline!, volumeId: 'v1', requestCompletion: async () => ({ ...response('方案', '经历'), finishReason: 'length' }), apiSettings: settings })).rejects.toThrow('被截断');
  });

  it('uses target-neighbor prose instead of unrelated recent chapters and respects unloaded bodies', async () => {
    const scopedNovel = { ...novel, chapters: [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({ index, title: `正文${index}`, summary: index === 6 ? '' : `摘要${index}`, goal: '', content: `正文${index}`, status: 'final' as const, contentStatus: index === 6 ? 'unloaded' as const : 'loaded' as const })),
    ] } as unknown as Novel;
    let prompt = '';
    let call = 0;
    const scopedOutline = { ...novel.outline!, volumes: [{ ...novel.outline!.volumes[0], chapters: [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({ index, title: `章纲${index}`, goal: `目标${index}` })) }] };
    await generateNovelChapterSchemes({ novel: scopedNovel, outline: scopedOutline, volumeId: 'v1', targetChapterIndexes: [6], instruction: '保留角色之间的旧约定',
      requestCompletion: async ({ messages }) => { prompt = messages[0].content; call += 1; return response(`局部${call}`, `目标${call}`); }, apiSettings: settings });
    expect(prompt).toContain('第4章《正文4》');
    expect(prompt).toContain('第6章《正文6》：（正文尚未加载）');
    expect(prompt).not.toContain('第1章《章纲1》');
    expect(prompt).not.toContain('第1章《正文1》');
    expect(prompt).toContain('【作者明确要求·最高优先级】\n保留角色之间的旧约定');
  });
});
