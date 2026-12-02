import { describe, expect, it } from 'vitest';
import type { Novel, NovelGenerationJob } from '@/types/tavern';
import { loadNovelStateDocuments, replaceNovelStateDocuments } from './novel-state-documents';

describe('novel generation job persistence', () => {
  it('round-trips manual writing round metadata as JSON', async () => {
    const job: NovelGenerationJob = {
      jobId: 'job-round',
      kind: 'write',
      mode: 'continue',
      status: 'paused',
      progress: 0.5,
      currentStep: '等待继续',
      chapterIndex: 8,
      chapterId: 'chapter-8',
      accumulatedContent: '第一轮正文',
      roundStartContent: '上一轮正文',
      finishChapter: false,
      draftNeedsContinuation: false,
      writingProgress: {
        summary: '已完成进入港口',
        remaining: '尚未调查仓库',
        chapterComplete: false,
        evidence: '进入港口',
      },
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
    };
    const novel = { id: 'novel-1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:01:00.000Z', novelGenerationJobs: [job] } as unknown as Novel;
    const writes: unknown[][] = [];
    const db = {
      runAsync: async (...args: unknown[]) => { writes.push(args); return { changes: 1 }; },
      getAllAsync: async (sql: string) => sql.includes('novel_generation_jobs') ? [{ contentJson: JSON.stringify(job) }] : [],
    };

    await replaceNovelStateDocuments(db as never, novel);
    const jobInsert = writes.find((args) => String(args[0]).includes('novel_generation_jobs') && String(args[0]).includes('INSERT'));
    expect(jobInsert).toBeTruthy();
    expect(JSON.parse(String(jobInsert?.[6]))).toMatchObject({
      roundStartContent: '上一轮正文',
      writingProgress: { chapterComplete: false, remaining: '尚未调查仓库' },
    });

    const loaded = await loadNovelStateDocuments(db as never, novel.id);
    expect(loaded.novelGenerationJobs?.[0]).toMatchObject({
      roundStartContent: '上一轮正文',
      finishChapter: false,
      writingProgress: { summary: '已完成进入港口', evidence: '进入港口' },
    });
  });
});
