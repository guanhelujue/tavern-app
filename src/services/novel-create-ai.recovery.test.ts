import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings } from '@/types/tavern';
import { requestCompletionWithUsage } from './llm';
import { generateSupportingCharacters, generateNovelFramework, type NovelFrameworkDraft } from './novel-create-ai';
import { EMPTY_PLAYER_PROFILE_FIELDS } from '@/utils/novel-player';

vi.mock('./llm', () => ({ requestCompletionWithUsage: vi.fn(), requestPlainCompletion: vi.fn() }));

const apiSettings = { temperature: 0.4, maxTokens: 2000 } as ApiSettings;
const framework: NovelFrameworkDraft = { ...EMPTY_PLAYER_PROFILE_FIELDS, playerName: '', playerPersona: '', playerMotive: '', worldName: '已有世界', worldEra: '', worldConflict: '', worldTone: '', mainPlot: '', initialStoryState: '', gameRules: '', cast: [] };
const reply = (value: unknown) => ({ content: JSON.stringify(value) });
beforeEach(() => { vi.mocked(requestCompletionWithUsage).mockReset(); });

describe('novel creation JSON recovery', () => {
  it('repairs a syntactically valid but unusable supporting-character array', async () => {
    const request = vi.mocked(requestCompletionWithUsage);
    request.mockResolvedValueOnce({ content: JSON.stringify([{ cast: {} }]) })
      .mockResolvedValueOnce({ content: JSON.stringify([{ cast: { name: '林澈', gender: '女' } }]) });

    const result = await generateSupportingCharacters({
      apiSettings,
      novelName: '测试小说',
      framework,
      recentReplyContent: '林澈站在门边。',
    });

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('林澈');
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('repairs an empty framework response even when the author has existing fields', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply({})).mockResolvedValueOnce(reply({ gameRules: '禁止越界' }));
    const result = await generateNovelFramework({ apiSettings, novelName: '测试', current: framework });
    expect(result.worldName).toBe('已有世界');
    expect(result.gameRules).toBe('禁止越界');
    expect(request).toHaveBeenCalledTimes(2);
  });
});
