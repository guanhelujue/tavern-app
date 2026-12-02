import { describe, expect, it } from 'vitest';

import type { NovelOutline } from '@/types/tavern';
import { applyNovelOutlinePatch } from './novel-outline-proposals';
import { getChapterPlans, getOutlineChapters, getVolumeSynopsis } from './novel-outline-structure';

const outline = {
  summary: '全书主线',
  chapters: [{ index: 1, title: '无卷章', goal: '先遇见异常' }],
  volumes: [{ id: 'v1', title: '第一卷', summary: '校园调查', chapters: [{ index: 2, title: '入学', goal: '进入校园' }], tone: '轻快', foreshadowing: '只露出零星异常', handoff: { incoming: '从无卷章承接', outgoing: '发现线索' } }],
  updatedAt: '',
} as NovelOutline & { chapters: { index: number; title: string; goal: string }[] };

describe('novel outline structure helpers', () => {
  it('keeps root and volume chapter plans distinct while exposing all plans', () => {
    expect(getOutlineChapters(outline).map((chapter) => chapter.index)).toEqual([1, 2]);
    expect(getChapterPlans(outline).map((chapter) => chapter.index)).toEqual([1]);
    expect(getChapterPlans(outline, 'v1').map((chapter) => chapter.index)).toEqual([2]);
  });

  it('merges volume constraints into the synopsis', () => {
    const synopsis = getVolumeSynopsis(outline.volumes[0]);
    expect(synopsis).toContain('校园调查');
    expect(synopsis).toContain('节奏与基调：轻快');
    expect(synopsis).toContain('卷末状态：发现线索');
  });

  it('applies root chapter proposal patches without creating a volume', () => {
    const appended = applyNovelOutlinePatch(outline, {
      op: 'append_chapters',
      chapters: [{ index: 3, title: '未分卷三', goal: '继续' }],
      beforeHash: 'test',
    });
    expect(appended?.chapters?.map((chapter) => chapter.index)).toEqual([1, 3]);
    expect(appended?.volumes).toHaveLength(1);
    const revised = applyNovelOutlinePatch(outline, {
      op: 'update_selected_chapters',
      chapterIndexes: [1],
      chapters: [{ index: 1, title: '修订', goal: '新目标' }],
      beforeHash: 'test',
    });
    expect(revised?.chapters?.[0].title).toBe('修订');
    expect(applyNovelOutlinePatch(outline, {
      op: 'append_chapters',
      chapters: [{ index: 2, title: '冲突', goal: '不得覆盖卷内章' }],
      beforeHash: 'test',
    })).toBeUndefined();
  });

  it('rejects a reorder that would duplicate one root chapter and lose another', () => {
    const source = { ...outline, chapters: [...outline.chapters, { index: 3, title: '后续', goal: '继续推进' }] };
    expect(applyNovelOutlinePatch(source, {
      op: 'reorder_chapters', chapterIndexes: [1, 1], beforeHash: 'test',
    })).toBeUndefined();
    expect(source.chapters.map((chapter) => chapter.index)).toEqual([1, 3]);
  });
});
