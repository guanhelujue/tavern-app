import { describe, expect, it } from 'vitest';
import type { NovelOutline } from '@/types/tavern';
import { applyChapterScheme } from './chapter-scheme';

const chapter = (index: number) => ({ index, title: `标题${index}`, goal: `情节${index}` });
const additions = [{ title: '新增甲', goal: '新的经历' }, { title: '新增乙', goal: '经历的结果' }];
const outline = (): NovelOutline => ({ summary: '原定方向', updatedAt: '', volumes: [
  { id: 'a', title: '甲', summary: '阶段一', chapters: [chapter(1), chapter(2)] },
  { id: 'b', title: '乙', summary: '阶段二', chapters: [chapter(3)] },
] });

describe('chapter scheme adoption', () => {
  it('can split one unwritten chapter and reflow later plans without changing their content', () => {
    const source = outline();
    const next = applyChapterScheme({ outline: source, volumeId: 'a', chapters: additions, targetIndexes: [2], proseIndexes: [1] });
    expect(next.volumes[0].chapters.map((item) => item.index)).toEqual([1, 2, 3]);
    expect(next.volumes[0].chapters[0]).toEqual(chapter(1));
    expect(next.volumes[1].chapters).toEqual([{ ...chapter(3), index: 4 }]);
    expect(source).toEqual(outline());
    expect(next.summary).toBe(source.summary);
  });
  it('inserts new experiences at a specific unwritten boundary', () => {
    const next = applyChapterScheme({ outline: outline(), volumeId: 'a', chapters: additions, insertAfterIndex: 1, proseIndexes: [1] });
    expect(next.volumes[0].chapters.map((item) => item.title)).toEqual(['标题1', '新增甲', '新增乙', '标题2']);
    expect(next.volumes[1].chapters[0].index).toBe(5);
  });
  it('keeps the selected starting number when earlier chapter numbers have gaps', () => {
    const source: NovelOutline = { summary: '主线', updatedAt: '', volumes: [], chapters: [chapter(1), chapter(5), chapter(6)] };
    const next = applyChapterScheme({ outline: source, chapters: additions, targetIndexes: [5], proseIndexes: [1] });
    expect(next.chapters?.map((item) => item.index)).toEqual([1, 5, 6, 7]);
    expect(next.chapters?.[1].title).toBe('新增甲');
  });
  it('never renumbers or replaces chapters linked to prose, including missing outline rows', () => {
    expect(() => applyChapterScheme({ outline: outline(), volumeId: 'a', chapters: additions, targetIndexes: [2], proseIndexes: [3] })).toThrow('挤占');
    expect(() => applyChapterScheme({ outline: outline(), volumeId: 'a', chapters: additions, targetIndexes: [1], proseIndexes: [1] })).toThrow('正文');
    const source = outline(); source.volumes[1].chapters = [];
    expect(() => applyChapterScheme({ outline: source, volumeId: 'a', chapters: additions, proseIndexes: [3] })).toThrow('挤占');
  });
  it('accepts fewer chapters without moving later written chapter numbers', () => {
    const next = applyChapterScheme({ outline: outline(), volumeId: 'a', chapters: [additions[0]], targetIndexes: [1, 2], proseIndexes: [3] });
    expect(next.volumes[0].chapters).toHaveLength(1);
    expect(next.volumes[1].chapters).toEqual([chapter(3)]);
  });
  it('supports ungrouped plans after existing prose without creating a volume', () => {
    const source: NovelOutline = { summary: '主线', updatedAt: '', volumes: [] };
    const next = applyChapterScheme({ outline: source, chapters: additions, proseIndexes: [1, 2] });
    expect(next.chapters?.map((item) => item.index)).toEqual([3, 4]);
    expect(next.volumes).toEqual([]);
  });
  it('rejects disjoint ranges and incomplete candidates', () => {
    const source = outline(); source.volumes[0].chapters.push(chapter(4));
    expect(() => applyChapterScheme({ outline: source, volumeId: 'a', chapters: additions, targetIndexes: [1, 4] })).toThrow('连续');
    expect(() => applyChapterScheme({ outline: source, chapters: [{ title: '', goal: '情节' }] })).toThrow('标题');
  });
});
