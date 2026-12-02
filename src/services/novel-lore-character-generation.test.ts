import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings, Novel } from '@/types/tavern';
import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import { createCharacterDossierV2 } from '@/features/character-dossier-v2/model';
import { requestCompletionWithUsage } from './llm';
import {
  createEmptyCastCharacter,
  extractNovelLocationsFromBackground,
} from './novel-create-ai';

vi.mock('./llm', () => ({ requestCompletionWithUsage: vi.fn(), requestPlainCompletion: vi.fn() }));

const apiSettings = { temperature: 0.4, maxTokens: 2000 } as ApiSettings;
const reply = (value: unknown) => ({
  content: JSON.stringify(value),
  promptTokens: 3,
  completionTokens: 5,
  model: 'test-model',
});

function savedCharacter() {
  const dossier = createCharacterDossierV2({ gender: '男', birthplace: '听雪峰山脚' });
  dossier.public.residence = '青衡宗外院';
  return {
    ...createEmptyCastCharacter(),
    id: 'cast-shenyan',
    name: '沈砚',
    aliases: ['阿砚'],
    affiliation: '青衡宗',
    profession: '外门执事',
    birthplace: '听雪峰山脚',
    background: '由谢长老收养并传授剑术。',
    personality: '谨慎少言',
    dossierV2: dossier,
  };
}

function characterSource(): Pick<Novel, 'cast' | 'novelStoryAnalysis'> {
  return {
    cast: [savedCharacter()],
    novelStoryAnalysis: {
      ...createEmptyStoryAnalysis(0),
      characters: [{ id: 'unfiled', name: '未建档人物', role: '配角', profile: '不应进入提示词。' }],
      characterStates: [],
      relationships: [],
    },
  };
}

beforeEach(() => vi.mocked(requestCompletionWithUsage).mockReset());

describe('novel lore generation character context', () => {
  it('uses relevant character facts for location extraction without relaxing the background source constraint', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({
      entries: [{ type: 'location', name: '听雪峰', aliases: [], content: '沈砚曾在此受剑术传承。' }],
    }));

    await expect(extractNovelLocationsFromBackground({
      apiSettings,
      novelName: '听雪录',
      background: '听雪峰位于东洲北境，沈砚曾在此修习。',
      characterSource: characterSource(),
    })).resolves.toHaveLength(1);
    const prompt = request.mock.calls[0]?.[0].messages[1].content as string;
    expect(prompt).toContain('沈砚');
    expect(prompt).toContain('由谢长老收养并传授剑术');

    vi.mocked(requestCompletionWithUsage).mockReset()
      .mockResolvedValueOnce(reply({
        entries: [{ type: 'location', name: '听雪峰山脚', aliases: [], content: '人物出生地。' }],
      }))
      .mockResolvedValueOnce(reply({
        entries: [{ type: 'location', name: '听雪峰山脚', aliases: [], content: '人物出生地。' }],
      }));
    await expect(extractNovelLocationsFromBackground({
      apiSettings,
      novelName: '听雪录',
      background: '听雪峰位于东洲北境，沈砚曾在此修习。',
      characterSource: characterSource(),
    })).rejects.toThrow('名称或别名未在世界背景中明确出现');
  });
});
