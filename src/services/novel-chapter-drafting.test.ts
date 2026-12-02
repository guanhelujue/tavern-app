import { describe, expect, it } from 'vitest';
import { appendChapterDraft } from './novel-chapter-drafting';

describe('appending a writing round', () => {
  it('removes a generated title from the first round and rejects a title-only reply', () => {
    expect(appendChapterDraft('', '第1章:阴影中的低语\n\n深秋的风吹进校园。')).toBe('深秋的风吹进校园。');
    expect(() => appendChapterDraft('', '第1章:阴影中的低语\n')).toThrow('新的正文');
  });
  it('removes duplicate chapter headers and overlapping continuation text', () => {
    const prefix = '他推门而入，屋内一片寂静，远处传来钟声。';
    expect(appendChapterDraft(prefix, `第1章 春夜\n${prefix.slice(-16)}随后有人点亮了灯。`)).toBe(`${prefix}\n\n随后有人点亮了灯。`);
    expect(() => appendChapterDraft('他推门而入。', '他推门而入。')).toThrow('重复');
    expect(() => appendChapterDraft('已有内容', '   ')).toThrow('新的正文');
  });
});
