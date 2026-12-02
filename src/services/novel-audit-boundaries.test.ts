import { describe, expect, it } from 'vitest';
import type { NovelOutline } from '@/types/tavern';
import { resolveNovelAuditBoundaries } from './novel-audit-boundaries';

function rootOutline() {
  return {
    summary: '主线',
    chapters: [
      { index: 1, title: '开端', goal: '建立冲突' },
      { index: 2, title: '转折', goal: '发现线索', sceneEnd: true },
      { index: 25, title: '推进', goal: '继续调查' },
    ],
    volumes: [],
    updatedAt: '2026-11-14T00:00:00.000Z',
  } satisfies NovelOutline;
}

describe('root-level outline audit boundaries', () => {
  it('does not treat a root-level chapter as a volume boundary', () => {
    const result = resolveNovelAuditBoundaries(25, rootOutline());
    expect(result.volume).toBe(false);
    expect(result.reasons).not.toContain('outline-volume-end');
  });

  it('starts a root scene after the previous explicit scene end', () => {
    const result = resolveNovelAuditBoundaries(25, rootOutline());
    expect(result.scene).toBe(false);

    const marked = rootOutline();
    marked.chapters = marked.chapters.map((chapter) => chapter.index === 25 ? { ...chapter, sceneEnd: true } : chapter);
    expect(resolveNovelAuditBoundaries(25, marked).sceneFromChapter).toBe(3);
  });
});
