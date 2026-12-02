import { describe, expect, it } from 'vitest';
import { buildNovelCharacterContext } from './novel-narrative-context';
import type { Novel } from '@/types/tavern';

describe('active story canon', () => {
  it('does not inject a world archive entry when its complete text is already in the foundation', () => {
    const novel = { id: 'n', name: '故事', worldName: '江城', worldEra: '能力体系：潮汐倒流。', gameRules: '幽灵不可被常人看见。', playerName: '', playerMotive: '',
      cast: [], characterDossiers: [],
      loreEntries: [
        { id: 'duplicate', type: 'world', name: '潮汐倒流', aliases: [], content: '能力体系：潮汐倒流。', enabled: true, updatedAt: '' },
        { id: 'new', type: 'world', name: '潮汐代价', aliases: [], content: '每次倒流只能持续一刻钟。', enabled: true, updatedAt: '' },
      ],
      initialStoryState: '', projectBrief: { premise: '', firstChapterGoal: '', ending: '', theme: '', plannedChapters: 1 },
    } as unknown as Novel;
    const context = buildNovelCharacterContext(novel, '第1章 潮汐倒流 潮汐代价');
    expect(context.match(/能力体系：潮汐倒流/g)?.length).toBe(1);
    expect(context).toContain('每次倒流只能持续一刻钟。');
  });

  it('keeps world entries on continuation instead of filtering against background that is not emitted', () => {
    const novel = { id: 'n', name: '故事', worldName: '江城', worldEra: '能力体系：潮汐倒流。', gameRules: '', playerName: '', playerMotive: '',
      cast: [], characterDossiers: [],
      loreEntries: [{ id: 'world', type: 'world', name: '潮汐倒流', aliases: [], content: '能力体系：潮汐倒流。', enabled: true, updatedAt: '' }],
      initialStoryState: '', projectBrief: { premise: '', firstChapterGoal: '', ending: '', theme: '', plannedChapters: 1 },
    } as unknown as Novel;
    const context = buildNovelCharacterContext(novel, '第3章', '已有正文', undefined, { continuation: true, continuationQuery: '潮汐倒流', chapterIndex: 3 });
    expect(context).toContain('能力体系：潮汐倒流。');
    const fromRecentText = buildNovelCharacterContext(novel, '继续写', '潮汐倒流', undefined, { continuation: true, chapterIndex: 3 });
    expect(fromRecentText).toContain('能力体系：潮汐倒流。');
  });

  it('does not inject obsolete serialized identity and opening beside the current values', () => {
    const novel = { id: 'n', name: '故事', worldName: '江城', worldEra: '高二开学', gameRules: '幽灵不可被常人看见', playerName: '', playerMotive: '',
      cast: [{ id: 's', name: '沈砚', isProtagonist: true, profession: '17岁高中生', motive: '返校', age: '17', gender: '男', height: '', weight: '', appearance: '', personality: '', speechStyle: '', background: '', strengths: '', weaknesses: '', habits: '', secrets: '' }],
      characterDossiers: [], loreEntries: [],
      initialStoryState: '三年后大学宿舍',
      projectBrief: { premise: '校园故事', firstChapterGoal: '死亡三天后返校', ending: '自主告别', theme: '轻松', plannedChapters: 40 },
      foundationPrompt: '【主角核心】\n身份：20岁大学生\n\n【开篇状态】\n三年后大学宿舍\n\n【自定义事实】\n旧铃不响',
    } as unknown as Novel;
    const context = buildNovelCharacterContext(novel, '第1章');
    expect(context).toContain('死亡三天后返校');
    expect(context).not.toContain('20岁大学生');
    expect(context).not.toContain('三年后大学宿舍');
  });
});
