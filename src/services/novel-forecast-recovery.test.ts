import { describe, expect, it, vi } from 'vitest';

import type { NovelChapter, NovelStoryAnalysis } from '@/types/tavern';
import { generateForecastRoutes, parseForecastOutput } from './novel-forecast';

const route = (title: string) => ({
  title, premise: '沿着线索推进',
  beats: [{ chapter: 1, summary: '发现线索' }],
  characterDecisions: [], hookAdvance: [],
  projectedChanges: { characters: [], relationships: [], world: [] },
  risks: [], intentScore: 70, intentRationale: '符合当前目标',
});

describe('forecast JSON recovery', () => {
  it('keeps complete route siblings when the final JSON delimiters were truncated', () => {
    const raw = JSON.stringify({ routes: [route('路线一'), route('路线二')] }).slice(0, -2);
    expect(parseForecastOutput(raw, 3).routes.map((item) => item.title)).toEqual(['路线一', '路线二']);
  });

  it('drops one malformed route without discarding valid routes', () => {
    const raw = JSON.stringify({ routes: [route('路线一'), { title: '损坏' }, route('路线三')] });
    expect(parseForecastOutput(raw, 3).routes.map((item) => item.title)).toEqual(['路线一', '路线三']);
  });

  it('captures a forecast request without future or stale state and uses reliable chapter summaries', async () => {
    const messages: { role: string; content: string }[][] = [];
    const completion = vi.fn(async (outbound: { role: string; content: string }[]) => {
      messages.push(outbound);
      return { content: JSON.stringify({ routes: [route('保留路线')] }) };
    });
    const analysis = {
      lastAnalyzedChapter: 12,
      worldFacts: [
        { subject: '旧规则', content: '第五章前成立', sourceChapter: 2, validFromChapter: 2, canon: true },
        { subject: '未来规则', content: '第九章才成立', sourceChapter: 9, validFromChapter: 9, canon: true },
        { subject: '过期规则', content: '第四章后失效', sourceChapter: 1, validFromChapter: 1, validUntilChapter: 4, canon: true },
        { subject: '失效规则', content: '不得发送', sourceChapter: 2, validFromChapter: 2, canon: true, stale: true },
      ],
      characters: [{ name: '聚合角色', role: '配角', profile: '晚于分歧点生成，不应发送' }],
      characterStates: [
        { characterId: 'past', currentState: '分歧点前状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 4 },
        { characterId: 'future', currentState: '分歧点后状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 6 },
        { characterId: 'stale', currentState: '失效状态', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 3, stale: true },
      ],
      hooks: [
        { keyword: '旧伏笔', description: '分歧点前埋下', status: 'open', startChapter: 2, lastAdvancedChapter: 4 },
        { keyword: '未来伏笔', description: '分歧点后才埋下', status: 'open', startChapter: 6, lastAdvancedChapter: 6 },
        { keyword: '失效伏笔', description: '不得发送', status: 'open', startChapter: 2, lastAdvancedChapter: 3, stale: true },
        { keyword: '分歧后回收', description: '分歧点时仍未回收', status: 'resolved', startChapter: 2, lastAdvancedChapter: 4, resolvedChapter: 7 },
      ],
      plotThreads: [{ title: '未来进度', kind: 'main', description: '聚合进度', progress: '晚于分歧点', startChapter: 1 }],
      chapterSummaries: [
        { chapter: 4, title: '第四章', events: '可靠摘要事件', stateChanges: '可靠摘要状态', hookActivity: '', mood: '', stale: false },
        { chapter: 5, title: '第五章', events: '过期摘要', stateChanges: '', hookActivity: '', mood: '', stale: true },
      ],
    } as unknown as NovelStoryAnalysis;
    const recentChapters = [4, 5, 6].map((index) => ({
      index, title: `第${index}章`, content: `正文结尾${index}`, status: 'final',
    })) as unknown as NovelChapter[];

    await generateForecastRoutes({
      novelName: '测试小说', mode: 'continue', divergenceChapter: 5, stateVersion: 1, fingerprint: 'fp',
      analysis, recentChapters,
      userGuide: { endingPreference: '', targetLength: '', mustKeep: '', mustAvoid: '' },
      completion,
    });

    const prompt = messages[0]?.[1]?.content ?? '';
    expect(prompt).toContain('旧规则');
    expect(prompt).not.toContain('未来规则');
    expect(prompt).not.toContain('过期规则');
    expect(prompt).not.toContain('失效规则');
    expect(prompt).not.toContain('聚合角色');
    expect(prompt).toContain('分歧点前状态');
    expect(prompt).not.toContain('分歧点后状态');
    expect(prompt).not.toContain('失效状态');
    expect(prompt).toContain('旧伏笔');
    expect(prompt).not.toContain('分歧后回收');
    expect(prompt).not.toContain('未来进度');
    expect(prompt).not.toContain('未来伏笔');
    expect(prompt).not.toContain('失效伏笔');
    expect(prompt).toContain('可靠摘要事件');
    expect(prompt).toContain('正文结尾4');
    expect(prompt).not.toContain('过期摘要');
    expect(prompt).toContain('正文结尾5');
    expect(prompt).not.toContain('第6章');
  });

  it('keeps the recent chapter endings when structured analysis is unavailable', async () => {
    let prompt = '';
    const completion = vi.fn(async (outbound: { role: string; content: string }[]) => {
      prompt = outbound[1]?.content ?? '';
      return { content: JSON.stringify({ routes: [route('正文路线')] }) };
    });
    await generateForecastRoutes({
      novelName: '无分析小说', gameRules: '禁用读心术', mode: 'continue', divergenceChapter: 3, stateVersion: 0, fingerprint: 'fp',
      analysis: null,
      recentChapters: [{ index: 3, title: '第三章', content: '正文末尾仍可用于推演。', status: 'final' } as unknown as NovelChapter],
      userGuide: { endingPreference: '', targetLength: '', mustKeep: '', mustAvoid: '' }, completion,
    });
    expect(prompt).toContain('依据原始正文推演');
    expect(prompt).toContain('正文末尾仍可用于推演。');
    expect(prompt).toContain('禁用读心术');
  });
});
