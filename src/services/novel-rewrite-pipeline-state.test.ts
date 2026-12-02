import { describe, expect, it, vi } from 'vitest';

import type { NovelChapter, NovelStoryAnalysis } from '@/types/tavern';
import { extractChapterStateDelta } from './novel-rewrite-pipeline';

const chapter: NovelChapter = {
  id: 'chapter-8',
  index: 8,
  title: '港口',
  content: '沈砚在港口找到了船长。',
  status: 'draft',
  createdAt: '',
  updatedAt: '',
} as NovelChapter;

const analysis = null as NovelStoryAnalysis | null;

function response(summary: Record<string, unknown>) {
  return {
    content: JSON.stringify({
      summaries: [summary],
      worldFacts: [],
      characters: [],
      characterStates: [],
      relationships: [],
      timeline: [],
      plotThreads: [],
      hooks: [],
      styleProfile: {
        pointOfView: '', sentenceLength: '', dialogueRatio: '', pacing: '', languageFeatures: '',
      },
    }),
  };
}

describe('extractChapterStateDelta', () => {
  it('requires a factual summary for the chapter being finalized', async () => {
    const completion = vi.fn().mockResolvedValue(response({
      chapter: 1,
      title: '港口',
      events: '沈砚在港口找到了船长。',
      stateChanges: '调查进入港口阶段。',
      hookActivity: '',
      mood: '',
    }));

    const delta = await extractChapterStateDelta({
      novelName: '测试小说', chapter, analysis, completion,
    });

    expect(delta.summaries).toEqual([expect.objectContaining({ chapter: 8, title: '港口' })]);
    expect(completion).toHaveBeenCalledTimes(1);
  });

  it('rejects a structurally valid response that has no usable chapter summary', async () => {
    const completion = vi.fn().mockResolvedValue(response({
      chapter: 1, title: '港口', events: '', stateChanges: '', hookActivity: '', mood: '',
    }));

    await expect(extractChapterStateDelta({
      novelName: '测试小说', chapter, analysis, completion,
    })).rejects.toThrow('状态摘要不完整');
  });
});
