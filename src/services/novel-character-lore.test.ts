import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import { EMPTY_PLAYER_PROFILE_FIELDS } from '@/utils/novel-player';
import { requestCompletionWithUsage } from './llm';
import {
  createEmptyCastCharacter,
  generateNovelCastCharacter,
  generateSupportingCharacters,
  identifySupportingCharacterCandidates,
  type NovelFrameworkDraft,
} from './novel-create-ai';

vi.mock('./llm', () => ({ requestCompletionWithUsage: vi.fn(), requestPlainCompletion: vi.fn() }));

const apiSettings = { temperature: 0.4, maxTokens: 2000 } as ApiSettings;
const framework: NovelFrameworkDraft = {
  ...EMPTY_PLAYER_PROFILE_FIELDS,
  playerName: '', playerPersona: '', playerMotive: '',
  worldName: '沧溟', worldEra: '海潮倒流的时代', worldConflict: '', worldTone: '',
  mainPlot: '', initialStoryState: '', gameRules: '潮汐倒转时禁止出海。', cast: [],
};
const lore = (patch: Partial<NovelLoreEntry>): NovelLoreEntry => ({
  id: patch.id ?? 'entry', type: 'faction', name: '青衡宗', aliases: ['青衡'],
  content: '掌管北境灵脉，弟子不得在潮汐倒转时出海。', enabled: true, updatedAt: '', ...patch,
});
const reply = (name = '林澈') => ({
  content: JSON.stringify({ cast: { name, gender: '女', profession: '斥候' } }),
  promptTokens: 3, completionTokens: 5,
});

beforeEach(() => vi.mocked(requestCompletionWithUsage).mockReset());

describe('character generation world lore context', () => {
  it('injects matching aliases and recursively referenced lore, excluding item/disabled/stale/unrelated entries', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply());
    const result = await generateNovelCastCharacter({
      apiSettings, novelName: '潮汐录', framework, current: createEmptyCastCharacter(),
      userBrief: '青衡弟子，曾在暗港和旧港见过断潮剑。',
      loreEntries: [
        lore({ id: 'faction', content: '青衡宗掌管北境灵脉，并与听雪峰互为盟友。' }),
        lore({ id: 'location', type: 'location', name: '听雪峰', aliases: [], content: '终年积雪，是青衡宗弟子的驻地。' }),
        lore({ id: 'item', type: 'item', name: '断潮剑', aliases: [], content: '独立物品，不绑定人物。' }),
        lore({ id: 'disabled', name: '暗港', content: '关闭条目。', enabled: false }),
        lore({ id: 'stale', name: '旧港', content: '过期条目。', stale: true }),
        lore({ id: 'other', name: '南境', aliases: [], content: '无关南境。' }),
      ],
    });
    expect(result.name).toBe('林澈');
    const prompt = request.mock.calls[0]?.[0].messages[1].content as string;
    expect(prompt).toContain('青衡宗掌管北境灵脉');
    expect(prompt).toContain('终年积雪，是青衡宗弟子的驻地');
    expect(prompt).not.toContain('独立物品，不绑定人物');
    expect(prompt).not.toContain('关闭条目');
    expect(prompt).not.toContain('过期条目');
    expect(prompt).not.toContain('无关南境');
  });

  it('passes related lore into evidence-based supporting character generation', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply('沈砚'));
    const result = await generateSupportingCharacters({
      apiSettings, novelName: '潮汐录', framework,
      existingCast: [], recentReplyContent: '沈砚守在青衡宗山门。',
      sourceSections: [{ label: '第一章', content: '沈砚守在青衡宗山门。' }],
      candidateHints: [{ name: '沈砚', role: '守门人', evidence: ['守在青衡宗山门'] }],
      loreEntries: [lore({ content: '青衡宗山门位于北境，守门人必须遵守潮汐禁令。' })],
    });
    expect(result).toHaveLength(1);
    const prompt = request.mock.calls[0]?.[0].messages[1].content as string;
    expect(prompt).toContain('青衡宗山门位于北境');
  });

  it('uses the current draft background when selecting related lore', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply());
    const draft = { ...createEmptyCastCharacter(), background: '幼年曾在雾港灯塔躲过一场风暴。' };
    await generateNovelCastCharacter({
      apiSettings, novelName: '潮汐录', framework, current: draft,
      userBrief: '请写一名谨慎的斥候。',
      loreEntries: [lore({ id: 'lighthouse', name: '雾港灯塔', content: '雾港灯塔每逢风暴会点亮蓝色引航灯。' })],
    });
    const prompt = request.mock.calls[0]?.[0].messages[1].content as string;
    expect(prompt).toContain('雾港灯塔每逢风暴会点亮蓝色引航灯');
  });

  it('reserves existing character aliases during evidence candidate detection', async () => {
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce({
      content: JSON.stringify([{ name: '阿砚', evidence: ['阿砚走进山门'] }]), promptTokens: 1, completionTokens: 1,
    });
    const candidates = await identifySupportingCharacterCandidates({
      apiSettings,
      existingCast: [{ ...createEmptyCastCharacter(), name: '沈砚', aliases: ['阿砚'] }],
      sourceSections: [{ label: '正文', content: '阿砚走进山门。' }],
    });
    expect(candidates).toEqual([]);
    expect(request.mock.calls[0]?.[0].messages[1].content).toContain('阿砚');
  });

  it('forwards cancellation to evidence-based character generation', async () => {
    const signalController = new AbortController();
    const request = vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce(reply('沈砚'));
    await generateSupportingCharacters({
      apiSettings, novelName: '潮汐录', framework, existingCast: [],
      recentReplyContent: '沈砚守在山门。', signal: signalController.signal,
      candidateHints: [{ name: '沈砚', role: '守门人', evidence: ['守在山门'] }],
    });
    expect(request.mock.calls[0]?.[0].signal).toBe(signalController.signal);
  });
});
