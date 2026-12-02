import { describe, expect, it } from 'vitest';

import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import type { NovelCastCharacter, NovelCharacterRelationship } from '@/types/tavern';
import { buildLoreCharacterContext, type LoreCharacterSource } from './novel-lore-character-context';

function character(id: string, name: string, patch: Partial<NovelCastCharacter> = {}): NovelCastCharacter {
  return {
    id, name, aliases: [], profession: '', age: '', gender: '', height: '', weight: '', appearance: '',
    personality: '', speechStyle: '', background: '', ...patch,
  };
}

function source(cast: NovelCastCharacter[], patch: Partial<NonNullable<LoreCharacterSource['novelStoryAnalysis']>> = {}): LoreCharacterSource {
  return { cast, novelStoryAnalysis: { ...createEmptyStoryAnalysis(2), ...patch } };
}

const relation = (patch: Partial<NovelCharacterRelationship>): NovelCharacterRelationship => ({
  id: 'r1', fromCharacter: 'a', toCharacter: 'b', relation: '师徒', description: '旧关系', atChapter: 1, ...patch,
});

describe('buildLoreCharacterContext', () => {
  it('selects by lore focus in affiliation/background and includes public facts only', () => {
    const saved = character('a', '陆昭', {
      aliases: ['昭昭'], profession: '捕快', affiliation: '玄河司', birthplace: '北境', background: '曾在玄河司受训。',
      dossierV2: { version: 2, public: { birthDate: '', residence: '临江城', bodyFat: '', measurements: '', shoeSize: '', bodyStats: '', clothingStyle: '', personalityAndLife: '怕冷' }, private: { variant: 'male', portraitUri: '', sexualResponse: '', intimacyProfile: '', penis: '', testiclesAndPubicHair: '', anus: '', intimateBody: '' } },
      aiSummary: { version: 1, sourceHash: 'x', fixedFacts: { name: '陆昭', gender: '', age: '', profession: '', affiliation: '', height: '', weight: '', bodyFat: '', measurements: '', shoeSize: '' }, appearanceAnchors: [], clothingAnchors: [], personalityCore: [], behaviorRules: [], speechRules: [], motivation: '', relationshipStances: [], hardLimits: [], privateFacts: ['不应泄露'] },
      privacy: { genitals: '不应泄露' },
    });
    const other = character('b', '沈砚', { profession: '医师', background: '住在南城。' });
    const text = buildLoreCharacterContext({ source: source([saved, other]), query: '玄河司' });
    expect(text).toContain('陆昭');
    expect(text).toContain('基础身份：捕快');
    expect(text).toContain('居住地：临江城');
    expect(text).toContain('背景：曾在玄河司受训。');
    expect(text).not.toContain('不应泄露');
    expect(text).not.toContain('怕冷');
    expect(text).not.toContain('沈砚');
  });

  it('keeps the saved public residence available as a hard fact', () => {
    const saved = character('a', '邱楚逸', {
      profession: '信息安全专业学生',
      dossierV2: { version: 2, public: { birthDate: '', residence: '春华院5号楼317室', bodyFat: '', measurements: '', shoeSize: '', bodyStats: '', clothingStyle: '', personalityAndLife: '' }, private: { variant: 'male', portraitUri: '', sexualResponse: '', intimacyProfile: '', penis: '', testiclesAndPubicHair: '', anus: '', intimateBody: '' } },
    });
    const text = buildLoreCharacterContext({ source: source([saved]), query: '邱楚逸 同寝室友' });
    expect(text).toContain('基础身份：信息安全专业学生');
    expect(text).toContain('居住地：春华院5号楼317室');
  });

  it('selects aliases and a locked current identity, but not unlocked or stale analysis candidates', () => {
    const saved = character('a', '陆昭', { aliases: ['昭昭'], profession: '捕快' });
    const analysis = createEmptyStoryAnalysis(2);
    analysis.characters = [{ id: 'story-a', canonicalId: 'a', name: '陆昭', role: '配角', profile: '' }, { id: 'candidate', name: '候选人', role: '配角', profile: '候选档案' }];
    analysis.characterStates = [
      { characterId: 'story-a', identity: '临时巡按', currentState: '', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 1, locked: true },
      { characterId: 'a', identity: '未采纳身份', currentState: '', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 2, locked: false },
    ];
    const text = buildLoreCharacterContext({ source: { cast: [saved], novelStoryAnalysis: analysis }, query: '昭昭' });
    expect(text).toContain('当前身份：临时巡按');
    expect(text).not.toContain('候选人');
    expect(text).not.toContain('候选档案');
    expect(buildLoreCharacterContext({ source: { cast: [saved], novelStoryAnalysis: analysis }, query: '候选人' })).toBe('');
  });

  it('uses locked dynamic relationships, respects deletion tombstones, and does not recurse', () => {
    const a = character('a', '陆昭', { aliases: ['昭昭'], relations: [
      { id: 'initial', targetName: '沈砚', label: '初始师徒', note: '卡面关系' },
      { id: 'initial-c', targetName: '顾遥', label: '初始盟友', note: '未确认动态不应覆盖' },
    ] });
    const b = character('b', '沈砚');
    const c = character('c', '顾遥');
    const d = character('d', '陆离');
    const analysis = createEmptyStoryAnalysis(3);
    analysis.relationships = [
      relation({ id: 'dynamic', fromCharacter: 'a', toCharacter: 'b', description: '现为师徒', locked: true, atChapter: 2 }),
      relation({ id: 'deleted', fromCharacter: 'a', toCharacter: 'd', relation: '旧盟友', description: '已删除', locked: true, deleted: true, atChapter: 3 }),
      relation({ id: 'unlocked', fromCharacter: 'a', toCharacter: 'c', relation: '推测', description: '不应传入', locked: false, atChapter: 4 }),
      relation({ id: 'unlocked-static', fromCharacter: 'a', toCharacter: 'c', relation: '推测覆盖', description: '未确认覆盖不应生效', locked: false, atChapter: 4 }),
    ];
    const text = buildLoreCharacterContext({ source: { cast: [a, b, c, d], novelStoryAnalysis: analysis }, query: '昭昭' });
    expect(text).toContain('现为师徒');
    expect(text).not.toContain('已删除');
    expect(text).not.toContain('不应传入');
    expect(text).not.toContain('初始师徒');
    expect(text).toContain('初始盟友');
    expect(text).not.toContain('推测覆盖');
    expect(text).toContain('沈砚');
    expect(text).not.toContain('陆离');
  });

  it('matches a runtime state saved under a cast name and emits a shared relation once', () => {
    const a = character('a', '陆昭');
    const b = character('b', '沈砚');
    const analysis = createEmptyStoryAnalysis(2);
    analysis.characterStates = [{ characterId: '陆昭', identity: '临时巡按', currentState: '', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 1, locked: true }];
    analysis.relationships = [relation({ id: 'locked', fromCharacter: 'a', toCharacter: 'b', relation: '师徒', description: '同一条关系', locked: true })];
    const text = buildLoreCharacterContext({ source: { cast: [a, b], novelStoryAnalysis: analysis }, query: '陆昭 沈砚' });
    expect(text).toContain('当前身份：临时巡按');
    expect(text.match(/同一条关系/g)?.length).toBe(1);
  });

  it('includes saved initial relations and enforces eight people and 3000 characters', () => {
    const cast = Array.from({ length: 10 }, (_, index) => character(`c${index}`, `人物${index}`, { background: '很长的公开背景'.repeat(80), relations: index === 0 ? [{ id: 'static', targetName: '人物9', label: '同门', note: '已保存关系' }] : [] }));
    const text = buildLoreCharacterContext({ source: source(cast), query: '人物' , focusKeys: ['人物'] });
    expect(text.length).toBeLessThanOrEqual(3000);
    expect(text.match(/^- 人物/gm)?.length).toBeLessThanOrEqual(8);
    expect(text).toContain('已保存关系');
  });

  it('keeps identity and relation before a long background within each person budget', () => {
    const saved = character('a', '陆昭', { background: '背景'.repeat(500) });
    const analysis = createEmptyStoryAnalysis(1);
    analysis.characterStates = [{ characterId: 'a', identity: '当前巡按', currentState: '', goal: '', motive: '', speakingStyle: '', knows: [], unknown: [], atChapter: 1, locked: true }];
    analysis.relationships = [relation({ id: 'locked', fromCharacter: 'a', toCharacter: 'b', relation: '师徒', description: '重要关系', locked: true })];
    const text = buildLoreCharacterContext({ source: { cast: [saved, character('b', '沈砚')], novelStoryAnalysis: analysis }, query: '陆昭' });
    expect(text.indexOf('当前身份：当前巡按')).toBeGreaterThan(-1);
    expect(text.indexOf('当前身份：当前巡按')).toBeLessThan(text.indexOf('背景：'));
  });

  it('returns empty for missing source or unrelated queries', () => {
    expect(buildLoreCharacterContext({ query: '陆昭' })).toBe('');
    expect(buildLoreCharacterContext({ source: source([character('a', '陆昭')]), query: '陌生地点' })).toBe('');
  });
});
