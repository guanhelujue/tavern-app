import { beforeEach, describe, expect, it, vi } from 'vitest';

import { generateNovelCastCharacter } from './character';
import { requestCreateCompletion } from './shared';

vi.mock('@/services/novel-create/shared', async () => {
  const actual = await vi.importActual<typeof import('./shared')>('./shared');
  return { ...actual, requestCreateCompletion: vi.fn() };
});

const request = vi.mocked(requestCreateCompletion);

const emptyCharacter = (id: string, name: string) => ({
  id, name, profession: '', age: '', gender: '', height: '', weight: '', birthplace: '', affiliation: '',
  appearance: '', personality: '', speechStyle: '', background: '', relations: [],
});

describe('novel cast generation name handling', () => {
  beforeEach(() => {
    request.mockReset();
    request.mockResolvedValue({
      raw: JSON.stringify({ cast: {
        name: '张煜', gender: '男', profession: '体育教育专业学生', age: '20', appearance: '阳光健壮',
        personality: '大大咧咧', speechStyle: '爽朗', background: '临港大学篮球队成员', relations: [],
      } }),
      usage: { promptTokens: 1, completionTokens: 1 },
    });
  });

  it.each([
    '主角叫邱楚逸，帮他建一个同寝室友，名字随便起',
    '帮我建一个主角的大学同寝室友，男的，体育特长生或者平时爱打篮球健身的阳光直男，名字你随便起一个顺口的就行',
  ])('keeps the structured model name for a roommate request: %s', async (userBrief) => {
    const result = await generateNovelCastCharacter({
      apiSettings: { temperature: 0.6, maxTokens: 2000 } as never,
      novelName: '定义',
      framework: { playerName: '邱楚逸', playerGender: '男' } as never,
      current: emptyCharacter('new', ''),
      existingCast: [emptyCharacter('hero', '邱楚逸') as never],
      userBrief,
    });
    expect(result.name).toBe('张煜');
  });
});
