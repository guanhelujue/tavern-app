import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requestPlainCompletion } from '../../services/llm';
import type { ApiSettings, Novel } from '../../types/tavern';
import {
  buildSceneInspirationSystemPrompt,
  isChapterContinuationIntent,
  requestSceneInspirationReply,
  trimInspirationHistory,
} from './generator';

vi.mock('../../services/llm', () => ({ requestPlainCompletion: vi.fn() }));

const novel = {
  name: '沧海问剑',
  worldName: '九州',
  worldEra: '宗门林立，秘境每十年开启一次。',
  gameRules: '作者约束：每章必须有具体行动。',
  cast: [{ name: '沈砚', profession: '学生', age: '17', personality: '克制', motive: '查明真相' }],
  outline: { volumes: [{ chapters: [{ index: 1, title: '入局', goal: '发现异常' }] }] },
  chapters: [{ index: 1, title: '开端', summary: '主角发现旧桥异象。', status: 'final' }],
} as unknown as Novel;

describe('scene inspiration request', () => {
  beforeEach(() => vi.clearAllMocks());

  it('injects the world and keeps the user prompt in charge', () => {
    const prompt = buildSceneInspirationSystemPrompt(novel, {
      modEnabled: true,
      modPrompt: '每次提供三个剧情思路。',
    });
    expect(prompt).toContain('宗门林立');
    expect(prompt).toContain('用户的提示词是主要要求');
    expect(prompt).toContain('每次提供三个剧情思路。');
    expect(prompt).not.toContain('年龄');
  });

  it('omits disabled extensions even when their saved text is nonempty', () => {
    const prompt = buildSceneInspirationSystemPrompt(novel, {
      modEnabled: false, modPrompt: 'DISABLED_MOD_TEXT',
    });
    expect(prompt).not.toContain('DISABLED_');
    expect(prompt).not.toContain('【MOD】');
    expect(prompt).not.toContain('SFW');
  });

  it('sends bounded recent history in continuous mode and keeps the current prompt once', async () => {
    vi.mocked(requestPlainCompletion).mockResolvedValueOnce('可以让拍卖会的筹码是修为。');

    const reply = await requestSceneInspirationReply({
      apiSettings: { maxTokens: 3200 } as ApiSettings,
      novel,
      prompt: '给我一个特别的秘境竞争玩法。',
      history: [
        { id: 'u1', role: 'user', content: '给我一个特别的秘境竞争玩法。' },
        { id: 'a1', role: 'assistant', content: '可以用筹码。' },
      ],
    });

    expect(reply).toBe('可以让拍卖会的筹码是修为。');
    expect(requestPlainCompletion).toHaveBeenCalledTimes(1);
    const request = vi.mocked(requestPlainCompletion).mock.calls[0]?.[0];
    expect(request?.messages).toHaveLength(4);
    expect(request?.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(request?.messages[1]?.content).toBe('给我一个特别的秘境竞争玩法。');
    expect(request?.messages[3]?.content).toBe('给我一个特别的秘境竞争玩法。');
    expect(request?.messages[0]?.content).toContain('公开角色卡');
    expect(request?.messages[0]?.content).toContain('最近定稿摘要');
  });

  it('retrieves lore from the current conversation and retains author rules', async () => {
    vi.mocked(requestPlainCompletion).mockResolvedValueOnce('可以');
    await requestSceneInspirationReply({ apiSettings: {} as ApiSettings, novel: { ...novel, loreEntries: [
      { id: 'gate', name: '雾门', type: 'world', aliases: ['北门'], content: '逢初一封门', enabled: true, updatedAt: '' },
    ] }, prompt: '第二天呢？', history: [{ id: 'p', role: 'user', content: '主角走到北门' }] });
    const system = vi.mocked(requestPlainCompletion).mock.calls[0][0].messages[0].content;
    expect(system).toContain('逢初一封门');
    expect(system).toContain(novel.gameRules);
  });

  it('supports single-turn mode without history', async () => {
    vi.mocked(requestPlainCompletion).mockResolvedValueOnce('只看当前问题。');
    await requestSceneInspirationReply({ apiSettings: { maxTokens: 3200 } as ApiSettings, novel, prompt: '只回答当前问题', history: [{ id: 'x', role: 'assistant', content: '旧话题' }], continuity: 'single' });
    const request = vi.mocked(requestPlainCompletion).mock.calls[0]?.[0];
    expect(request?.messages).toHaveLength(2);
  });

  it('classifies continuation commands before making a model request', () => {
    expect(isChapterContinuationIntent('下一章')).toBe(true);
    expect(isChapterContinuationIntent('继续写正文！')).toBe(true);
    expect(isChapterContinuationIntent('帮我设计一个下一章的冲突')).toBe(false);
  });

  it('trims history by count and character budget', () => {
    const result = trimInspirationHistory(Array.from({ length: 20 }, (_, index) => ({ id: `${index}`, role: 'assistant' as const, content: 'x'.repeat(100) })), 3, 180);
    expect(result).toHaveLength(2);
    expect(result.every((message) => message.content.length <= 100)).toBe(true);
  });

  it('prioritizes an explicitly requested late chapter and excludes future finalized chapters', async () => {
    vi.mocked(requestPlainCompletion).mockResolvedValueOnce('围绕目标章展开。');
    const lateNovel = {
      ...novel,
      outline: { volumes: [{ chapters: Array.from({ length: 80 }, (_, index) => ({ index: index + 1, title: `章节${index + 1}`, goal: `目标${index + 1}` })) }] },
      chapters: [
        { index: 79, title: '第七十九章', summary: '上一章已定稿。', status: 'final' },
        { index: 80, title: '第八十章', summary: '目标章已定稿。', status: 'final' },
        { index: 81, title: '第八十一章', summary: '未来定稿，不应作为过去。', status: 'final' },
      ],
    } as unknown as Novel;

    await requestSceneInspirationReply({ apiSettings: { maxTokens: 3200 } as ApiSettings, novel: lateNovel, prompt: '请围绕第80章设计沈砚的转折。' });

    const system = String(vi.mocked(requestPlainCompletion).mock.calls[0]?.[0].messages[0]?.content);
    expect(system).toContain('第80章《章节80》');
    expect(system).toContain('上一章已定稿。');
    expect(system).not.toContain('未来定稿，不应作为过去。');
  });

  it('selects a character by alias even when it is outside the default card window', async () => {
    vi.mocked(requestPlainCompletion).mockResolvedValueOnce('使用别名命中的角色。');
    const cast = Array.from({ length: 13 }, (_, index) => ({ name: `角色${index + 1}`, profession: '', age: '', personality: '', motive: '' }));
    cast.push({ name: '沈砚', profession: '学生', age: '17', personality: '克制', motive: '查明真相', aliases: ['阿砚'] } as typeof cast[number]);

    await requestSceneInspirationReply({
      apiSettings: { maxTokens: 3200 } as ApiSettings,
      novel: { ...novel, cast } as unknown as Novel,
      prompt: '请写阿砚在秘境中的选择。',
    });

    const system = String(vi.mocked(requestPlainCompletion).mock.calls[0]?.[0].messages[0]?.content);
    expect(system).toContain('沈砚');
    expect(system).toContain('阿砚');
  });
});
