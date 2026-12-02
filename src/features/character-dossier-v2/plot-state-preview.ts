import type { NovelCastCharacter, NovelStoryAnalysis } from '@/types/tavern';
import { formatStoryCharacterStateForPrompt } from '@/services/character-prompt-context';

export type PlotStateDraft = {
  name: string; identity: string; age: string; appearance: string; personality: string;
  speakingStyle: string; situation: string; goal: string; motive: string;
  knows: string; unknown: string; inputOverride: string;
};
type Field<K extends string = string> = { key: K; label: string; multiline?: boolean };
type Group<K extends string = string> = { title: string; fields: Field<K>[] };

export const PLOT_GROUPS: Group<keyof PlotStateDraft>[] = [
  { title: '当前人物', fields: [
    { key: 'name', label: '当前称呼' }, { key: 'age', label: '当前年龄' },
    { key: 'identity', label: '身份与立场', multiline: true }, { key: 'appearance', label: '当前外观', multiline: true },
  ] },
  { title: '性格与表达', fields: [
    { key: 'personality', label: '性格', multiline: true }, { key: 'speakingStyle', label: '当前说话方式', multiline: true },
  ] },
  { title: '当前状态', fields: [
    { key: 'situation', label: '当前处境', multiline: true }, { key: 'goal', label: '当前目标', multiline: true },
    { key: 'motive', label: '当前动机', multiline: true }, { key: 'knows', label: '已知信息（每行一项）', multiline: true },
    { key: 'unknown', label: '未知信息（每行一项）', multiline: true },
  ] },
];

export function emptyPlotState(name = ''): PlotStateDraft {
  return { name, identity: '', age: '', appearance: '', personality: '', speakingStyle: '', situation: '', goal: '', motive: '', knows: '', unknown: '', inputOverride: '' };
}
const clean = (value: string) => value.trim().replace(/[ \t]+/g, ' ');

export function buildPlotStatePreview(characters: readonly { id: string; plot: PlotStateDraft }[], selectedIds: readonly string[], scene: string): string {
  const selected = new Set(selectedIds); const seen = new Set<string>(); const people: string[] = [];
  for (const character of characters) {
    if (!selected.has(character.id) || seen.has(character.id)) continue;
    seen.add(character.id); const state = character.plot;
    if (!Object.values(state).some((value) => value.trim())) continue;
    const hasOverride = Boolean(clean(state.inputOverride));
    people.push(formatStoryCharacterStateForPrompt(
      { name: clean(state.name) || '未命名人物', role: '', profile: '', appearance: '', personality: '', speechStyle: '', background: '', motivation: '', affiliation: '' },
      {
        characterId: character.id,
        displayName: clean(state.name) || '未命名人物',
        identity: hasOverride ? '' : clean(state.identity),
        age: hasOverride ? '' : clean(state.age),
        appearance: hasOverride ? '' : clean(state.appearance),
        personality: hasOverride ? '' : clean(state.personality),
        inputOverride: clean(state.inputOverride),
        currentState: hasOverride ? '' : clean(state.situation),
        goal: hasOverride ? '' : clean(state.goal),
        motive: hasOverride ? '' : clean(state.motive),
        speakingStyle: hasOverride ? '' : clean(state.speakingStyle),
        knows: hasOverride ? [] : state.knows.split('\n').map(clean).filter(Boolean),
        unknown: hasOverride ? [] : state.unknown.split('\n').map(clean).filter(Boolean),
        atChapter: 0,
      },
    ));
  }
  if (!people.length) return '';
  return [clean(scene) ? `【共同场景】\n${clean(scene)}` : '', ...people].filter(Boolean).join('\n\n');
}

export function createCharacterPlotState(character: NovelCastCharacter, analysis?: NovelStoryAnalysis): PlotStateDraft {
  const analyzed = analysis?.characters.find((item) => !item.stale && (item.canonicalId === character.id || item.id === character.id || (character.name.trim() && item.name.trim() === character.name.trim())));
  const state = analysis?.characterStates.find((item) => !item.stale && (item.characterId === character.id || item.characterId === analyzed?.id));
  return {
    ...emptyPlotState(state?.displayName || analyzed?.name || character.name),
    identity: state?.identity ?? '', age: state?.age ?? '', appearance: state?.appearance ?? analyzed?.appearance ?? '',
    personality: state?.personality ?? analyzed?.personality ?? '', speakingStyle: state?.speakingStyle || analyzed?.speechStyle || '',
    situation: state?.currentState ?? '', goal: state?.goal ?? '', motive: state?.motive ?? '',
    knows: state?.knows?.join('\n') ?? '', unknown: state?.unknown?.join('\n') ?? '', inputOverride: state?.inputOverride ?? '',
  };
}
