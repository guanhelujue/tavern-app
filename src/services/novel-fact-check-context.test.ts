import { beforeEach, describe, expect, it, vi } from 'vitest';

import { factCheckChapter } from './novel-continuation-pipeline';
import { requestCompletionWithUsage } from '@/services/llm';

vi.mock('@/services/llm', () => ({
  requestCompletionWithUsage: vi.fn(),
  isTruncationFinishReason: (reason: unknown) => reason === 'length',
}));

const request = vi.mocked(requestCompletionWithUsage);

describe('fact check approved character facts', () => {
  beforeEach(() => {
    request.mockReset();
    request.mockResolvedValue({
      content: JSON.stringify({ issues: [], foreshadowings: [] }),
      promptTokens: 1,
      completionTokens: 1,
      model: 'review-model',
    });
  });

  it('sends approved identity, residence and relationship facts with explicit evidence rules', async () => {
    const novel = {
      cast: [{
        id: 'hero', name: '邱楚逸', aliases: [], profession: '信息安全专业学生', age: '20', gender: '男',
        height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '',
        dossierV2: { version: 2, public: { birthDate: '', residence: '春华院5号楼317室', bodyFat: '', measurements: '', shoeSize: '', bodyStats: '', clothingStyle: '', personalityAndLife: '' }, private: { variant: 'male', portraitUri: '', sexualResponse: '', intimacyProfile: '', penis: '', testiclesAndPubicHair: '', anus: '', intimateBody: '' } },
        relations: [{ id: 'r', targetName: '张煜', label: '同寝室友', note: '' }],
      }],
      gameRules: '', worldEra: '', worldConflict: '', worldName: '', loreEntries: [],
      novelStoryAnalysis: undefined,
    } as never;
    await factCheckChapter({
      apiSettings: {} as never,
      novel,
      chapter: { index: 1, title: '开端', content: '邱楚逸回到春华院5号楼317室，张煜在门口等他。' },
      recentChapters: [],
    });
    const [options] = request.mock.calls[0] ?? [];
    const system = String(options?.messages?.[0]?.content ?? '');
    const user = String(options?.messages?.[1]?.content ?? '');
    expect(system).toContain('逐项核对姓名、职业/身份、年龄、所属、公开居住地与已确认关系');
    expect(system).toContain('不要把不同专业、教材或生活用品直接判定为人物身份冲突');
    expect(user).toContain('职业：信息安全专业学生');
    expect(user).toContain('居住地：春华院5号楼317室');
    expect(user).toContain('邱楚逸回到春华院5号楼317室');
  });
});
