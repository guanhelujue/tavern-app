import type { Novel, NovelCastCharacter, NovelCharacterState, NovelStoryAnalysis, NovelStoryCharacter } from '@/types/tavern';
import { resolveCharacterContextMode } from '@/domain/character/usage';

function compactText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function compactList(value: unknown, maxItems: number, maxChars: number): string {
  if (!Array.isArray(value)) return '';
  return value
    .map((item) => compactText(item, maxChars))
    .filter(Boolean)
    .filter((item, index, values) => values.indexOf(item) === index)
    .slice(0, maxItems)
    .join('、');
}

/**
 * Render mutable story state separately from the stable character card. This
 * keeps injuries, current goals and information boundaries out of the dossier
 * while still making them explicit to the writing model.
 */
export function formatCharacterRuntimeStateForPrompt(
  state: NovelCharacterState | null | undefined,
): string {
  if (!state || state.stale) return '';

  const knows = compactList(state.knows, 6, 72);
  const unknown = compactList(state.unknown, 6, 72);
  const parts = [
    Number.isFinite(state.atChapter) && state.atChapter > 0 ? `截至第${state.atChapter}章` : '',
    compactText(state.currentState, 160) ? `现状：${compactText(state.currentState, 160)}` : '',
    compactText(state.goal, 120) ? `当前目标：${compactText(state.goal, 120)}` : '',
    compactText(state.motive, 120) ? `当前动机：${compactText(state.motive, 120)}` : '',
    compactText(state.speakingStyle, 100)
      ? `当前说话方式：${compactText(state.speakingStyle, 100)}`
      : '',
    knows ? `已知：${knows}` : '',
    unknown ? `未知：${unknown}` : '',
  ].filter(Boolean);

  return parts.join('；');
}

/**
 * Render the approved public card facts that must survive even when no
 * runtime story state has been recorded yet. This is deliberately compact and
 * excludes private dossier fields and model-authored summaries.
 */
export function formatApprovedCharacterCardForPrompt(character: NovelCastCharacter): string {
  const residence = character.dossierV2?.public.residence?.trim() ?? '';
  const parts = [
    `【${compactText(character.name, 80) || '未命名人物'}${character.isProtagonist ? '·主角' : ''}】`,
    character.aliases?.length ? `别名：${compactList(character.aliases, 6, 40)}` : '',
    typeof character.profession === 'string' && character.profession.trim() ? `职业：${compactText(character.profession, 80)}` : '',
    typeof character.age === 'string' && character.age.trim() ? `年龄：${compactText(character.age, 40)}` : '',
    typeof character.gender === 'string' && character.gender.trim() ? `性别：${compactText(character.gender, 20)}` : '',
    character.affiliation?.trim() ? `所属：${compactText(character.affiliation, 80)}` : '',
    character.birthplace?.trim() ? `出生地：${compactText(character.birthplace, 80)}` : '',
    residence ? `居住地：${compactText(residence, 100)}` : '',
    typeof character.background === 'string' && character.background.trim() ? `背景：${compactText(character.background, 180)}` : '',
  ].filter(Boolean);
  return parts.join('；');
}

function characterKeys(character: Pick<Novel['cast'][number], 'id' | 'name' | 'aliases'>) {
  return [character.id, character.name, ...(character.aliases ?? [])]
    .map((value) => value.trim().toLocaleLowerCase())
    .filter(Boolean);
}

/**
 * Pick only plot-state characters for the writing prompt. Resident characters
 * keep a compact current state; on-demand characters require a scene/name hit.
 * Static cards and AI summaries are deliberately absent from this seam.
 */
export function selectCurrentStoryCharacters(
  novel: Novel,
  characters: readonly NovelStoryCharacter[],
  query: string,
  options: { sceneParticipantIds?: readonly string[] } = {},
): NovelStoryCharacter[] {
  const queryText = query.toLocaleLowerCase();
  const sceneIds = new Set((options.sceneParticipantIds ?? []).map((id) => id.trim().toLocaleLowerCase()).filter(Boolean));
  const castByKey = new Map<string, Novel['cast'][number]>();
  for (const character of novel.cast ?? []) {
    for (const key of characterKeys(character)) castByKey.set(key, character);
  }
  return characters.filter((character) => {
    if (character.stale) return false;
    const cast = castByKey.get(character.id.trim().toLocaleLowerCase())
      ?? castByKey.get(character.name.trim().toLocaleLowerCase())
      ?? (character.aliases ?? []).map((alias) => castByKey.get(alias.trim().toLocaleLowerCase())).find(Boolean);
    if (resolveCharacterContextMode(cast) === 'resident') return true;
    const keys = cast ? characterKeys(cast) : [character.id, character.name, ...(character.aliases ?? [])];
    const storyKeys = [character.id, character.canonicalId, character.name, ...(character.aliases ?? [])]
      .filter(Boolean).map((key) => key!.trim().toLocaleLowerCase());
    return [...storyKeys, ...(cast ? characterKeys(cast) : [])].some((key) => sceneIds.has(key))
      || keys.some((key) => key && queryText.includes(key));
  });
}

export type CurrentStoryCharacterEntry = {
  character: NovelStoryCharacter;
  state: NovelCharacterState | undefined;
};

/** Build the prompt registry from approved cast, then attach analysis state by
 * cast id/canonical id/name. Hand-created cast therefore works before analysis. */
export function selectCurrentStoryCharacterEntries(
  novel: Novel,
  analysis: NovelStoryAnalysis | null | undefined,
  query: string,
  options: { sceneParticipantIds?: readonly string[]; chapterIndex?: number } = {},
): CurrentStoryCharacterEntry[] {
  const storyCharacters = analysis?.characters ?? [];
  const states = analysis?.characterStates ?? [];
  const cast = novel.cast ?? [];
  const stateFor = (item: Novel['cast'][number], story?: NovelStoryCharacter) => states
    .filter((state) => options.chapterIndex === undefined || state.atChapter <= options.chapterIndex)
    .sort((a, b) => b.atChapter - a.atChapter)
    .find((state) => {
    const id = state.characterId.trim().toLocaleLowerCase();
    return id === item.id.trim().toLocaleLowerCase()
      || id === story?.id.trim().toLocaleLowerCase()
      || id === story?.canonicalId?.trim().toLocaleLowerCase()
      || id === item.name.trim().toLocaleLowerCase()
      || (item.aliases ?? []).some((alias) => id === alias.trim().toLocaleLowerCase())
      || (story?.aliases ?? []).some((alias) => id === alias.trim().toLocaleLowerCase());
    });
  const storyFor = (item: Novel['cast'][number]) => storyCharacters.find((story) => {
    const keys = [story.id, story.canonicalId, story.name, ...(story.aliases ?? [])].filter(Boolean).map((value) => value!.trim().toLocaleLowerCase());
    return keys.includes(item.id.trim().toLocaleLowerCase()) || keys.includes(item.name.trim().toLocaleLowerCase()) || (item.aliases ?? []).some((alias) => keys.includes(alias.trim().toLocaleLowerCase()));
  });
  const entries = cast.map((item) => {
    const story = storyFor(item);
    const character: NovelStoryCharacter = story ?? {
      id: item.id,
      name: item.name,
      aliases: item.aliases,
      role: item.isProtagonist ? '主角' : '配角',
      profile: '',
      appearance: '',
      personality: '',
      speechStyle: '',
      background: '',
      affiliation: '',
    };
    return { character, state: stateFor(item, story) };
  });
  const available = entries.filter((entry): entry is CurrentStoryCharacterEntry => Boolean(entry));
  const selected = selectCurrentStoryCharacters(novel, available.map((entry) => entry.character), query, options);
  return available.filter((entry) => selected.some((item) => item.id === entry.character.id));
}

/** Names that make a relationship relevant to this scene, excluding resident
 * characters that are merely available for continuity. */
export function selectCurrentStoryParticipants(
  novel: Novel,
  characters: readonly NovelStoryCharacter[],
  query: string,
  options: { sceneParticipantIds?: readonly string[] } = {},
): NovelStoryCharacter[] {
  const queryText = query.toLocaleLowerCase();
  const sceneIds = new Set((options.sceneParticipantIds ?? []).map((id) => id.trim().toLocaleLowerCase()).filter(Boolean));
  return selectCurrentStoryCharacters(novel, characters, query, options).filter((character) => {
    const cast = (novel.cast ?? []).find((candidate) => candidate.id.trim().toLocaleLowerCase() === character.id.trim().toLocaleLowerCase())
      ?? (novel.cast ?? []).find((candidate) => characterKeys(candidate).includes(character.name.trim().toLocaleLowerCase()));
    const keys = cast ? characterKeys(cast) : [character.id, character.name, ...(character.aliases ?? [])];
    const storyKeys = [character.id, character.canonicalId, character.name, ...(character.aliases ?? [])]
      .filter(Boolean).map((key) => key!.trim().toLocaleLowerCase());
    return [...storyKeys, ...(cast ? characterKeys(cast) : [])].some((key) => sceneIds.has(key))
      || keys.some((key) => key && queryText.includes(key));
  });
}

export function selectCurrentStoryParticipantEntries(
  novel: Novel,
  entries: readonly CurrentStoryCharacterEntry[],
  query: string,
  options: { sceneParticipantIds?: readonly string[] } = {},
): CurrentStoryCharacterEntry[] {
  const queryText = query.toLocaleLowerCase();
  const sceneIds = new Set((options.sceneParticipantIds ?? []).map((id) => id.trim().toLocaleLowerCase()).filter(Boolean));
  return entries.filter((entry) => {
    const character = entry.character;
    const cast = (novel.cast ?? []).find((candidate) => characterKeys(candidate).some((key) => [character.id, character.canonicalId, character.name, ...(character.aliases ?? [])].filter(Boolean).map((value) => value!.trim().toLocaleLowerCase()).includes(key)));
    const keys = [character.id, character.canonicalId, character.name, ...(character.aliases ?? [])].filter(Boolean).map((value) => value!.trim().toLocaleLowerCase());
    return [...keys, ...(cast ? characterKeys(cast) : [])].some((key) => sceneIds.has(key) || queryText.includes(key));
  });
}

/** Compact state-only line for context-pack / prompt assembly. */
export function formatStoryCharacterStateForPrompt(
  character: Pick<NovelStoryCharacter, 'name' | 'role' | 'appearance' | 'personality' | 'speechStyle' | 'background' | 'motivation' | 'affiliation'> & { profile?: string },
  state: NovelCharacterState | null | undefined,
): string {
  if (!state || state.stale) return '';
  const runtime = formatCharacterRuntimeStateForPrompt(state);
  const value = state as NovelCharacterState & { displayName?: string; identity?: string; age?: string; inputOverride?: string };
  const override = typeof value.inputOverride === 'string' ? value.inputOverride.trim() : '';
  if (override) return override;
  const identity = compactText(value.identity, 100);
  const age = compactText(value.age, 48);
  const appearance = compactText(value.appearance, 120);
  const personality = compactText(value.personality, 120);
  if (!override && !identity && !age && !appearance && !personality && !runtime) return '';
  return [
    `【${compactText(value.displayName || character.name, 80) || character.name}】`,
    override,
    identity ? `身份：${identity}` : '',
    age ? `年龄：${age}` : '',
    appearance ? `当前外观：${appearance}` : '',
    personality ? `当前性格：${personality}` : '',
    runtime,
  ].filter(Boolean).join('；');
}
