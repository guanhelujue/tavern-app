import { createEmptyStoryAnalysis } from '@/constants/novel-story-state';
import { mergeStoryAnalysisDelta } from '@/services/novel-story-state-delta';
import type { Novel, NovelCharacterRelationship, NovelCharacterRuntimeInput, NovelCharacterState, NovelSceneState, NovelStoryAnalysis } from '@/types/tavern';
import type { CharacterFilingState } from '@/types/character-filing';

type RuntimePatch = { novelStoryAnalysis?: NovelStoryAnalysis; sceneState?: NovelSceneState; characterFiling?: CharacterFilingState };

export function updateCharacterScope(novel: Novel, patch: RuntimePatch): Novel {
  return { ...novel, ...patch, updatedAt: new Date().toISOString() };
}

/** Save one person's state and shared edges without copying the basic dossier. */
export function saveCharacterRuntime(novel: Novel, characterId: string, input: NovelCharacterRuntimeInput): Novel {
  const cast = novel.cast;
  const character = cast.find((item) => item.id === characterId);
  if (!character) throw new Error('人物已不存在，无法保存剧情态。');
  const analysis = novel.novelStoryAnalysis ?? createEmptyStoryAnalysis(0);
  const normalized = (value: string) => value.trim().toLocaleLowerCase();
  const identity = new Map<string, string>();
  for (const item of cast) {
    for (const name of [item.id, item.name, ...(item.aliases ?? [])]) if (name.trim()) identity.set(normalized(name), item.id);
  }
  for (const item of analysis.characters) {
    const linked = [item.canonicalId ?? '', item.name, ...(item.aliases ?? [])]
      .map((name) => identity.get(normalized(name))).find(Boolean);
    if (linked) identity.set(normalized(item.id), linked);
  }
  const canonical = (value: string) => identity.get(normalized(value)) ?? value.trim();
  const oldState = analysis.characterStates.find((item) => canonical(item.characterId) === characterId);
  const value = { ...oldState, ...input.state };
  const state: NovelCharacterState | undefined = Object.keys(input.state).length ? {
    characterId,
    displayName: value.displayName?.trim() || character.name,
    identity: value.identity?.trim() ?? '', age: value.age?.trim() ?? '',
    appearance: value.appearance?.trim() ?? '', personality: value.personality?.trim() ?? '',
    currentState: value.currentState?.trim() ?? '', goal: value.goal?.trim() ?? '', motive: value.motive?.trim() ?? '',
    speakingStyle: value.speakingStyle?.trim() ?? '',
    knows: [...new Set((value.knows ?? []).map((item) => item.trim()).filter(Boolean))],
    unknown: [...new Set((value.unknown ?? []).map((item) => item.trim()).filter(Boolean))],
    inputOverride: value.inputOverride?.trim() || undefined,
    atChapter: analysis.lastAnalyzedChapter,
    locked: true, stale: false, stateVersion: analysis.stateVersion + 1,
  } : undefined;
  const pair = (from: string, to: string) => `${canonical(from)}\u0000${canonical(to)}`;
  const related = (from: string, to: string) => canonical(from) === characterId || canonical(to) === characterId;
  const edges = new Map<string, NovelCharacterRelationship>();
  for (const relation of input.relationships ?? []) {
    if (!related(relation.fromCharacter, relation.toCharacter)) throw new Error('只能在个人档案中修改与此人有关的关系。');
    if (!relation.toCharacter.trim() || !relation.fromCharacter.trim() || !relation.relation.trim()) throw new Error('请填写关系人物和关系名称。');
    const from = canonical(relation.fromCharacter), to = canonical(relation.toCharacter);
    if (from === to) throw new Error('关系不能指向人物自身。');
    edges.set(pair(from, to), { ...relation, fromCharacter: from, toCharacter: to, relation: relation.relation.trim(), description: relation.description.trim(), atChapter: analysis.lastAnalyzedChapter, locked: true, stale: false, deleted: false, stateVersion: analysis.stateVersion + 1 });
  }
  const prior = [...analysis.relationships];
  for (const owner of cast) for (const relation of owner.relations ?? []) {
    const target = relation.targetCastId || relation.targetName;
    if (related(owner.id, target) && !prior.some((edge) => pair(edge.fromCharacter, edge.toCharacter) === pair(owner.id, target))) {
      prior.push({ id: `card:${owner.id}:${relation.id}`, fromCharacter: owner.id, toCharacter: target, relation: relation.label, description: relation.note ?? '', atChapter: 0 });
    }
  }
  const relationships = prior.flatMap((relation) => {
    if (!related(relation.fromCharacter, relation.toCharacter)) return [relation];
    if (edges.has(pair(relation.fromCharacter, relation.toCharacter))) return [];
    return [{ ...relation, fromCharacter: canonical(relation.fromCharacter), toCharacter: canonical(relation.toCharacter), deleted: true, locked: true, stale: false }];
  }).concat([...edges.values()]);
  return updateCharacterScope(novel, { novelStoryAnalysis: {
    ...analysis,
    characters: analysis.characters.map((item) => canonical(item.id) === characterId ? { ...item, canonicalId: characterId } : item),
    characterStates: state ? [...analysis.characterStates.filter((item) => canonical(item.characterId) !== characterId), state] : analysis.characterStates,
    relationships: input.relationships ? relationships : analysis.relationships,
    stateVersion: analysis.stateVersion + 1,
    manifest: { ...analysis.manifest, updatedAt: new Date().toISOString() },
  } });
}

/** Keep chapter-end scene information once, alongside the shared analysis. */
export function sceneStateFromAnalysis(analysis: NovelStoryAnalysis, cast: Novel['cast']): NovelSceneState | undefined {
  const latest = analysis.chapterSummaries.filter((row) => !row.stale)
    .sort((left, right) => right.chapter - left.chapter)[0];
  const summary = latest?.stateChanges.trim();
  if (!summary) return undefined;
  const text = `${latest.events}\n${summary}`.toLocaleLowerCase();
  return {
    summary,
    participantIds: cast.filter((person) => [person.name, ...(person.aliases ?? [])]
      .some((name) => name.trim() && text.includes(name.trim().toLocaleLowerCase()))).map((person) => person.id),
    sourceTurnId: `analysis:${latest.chapter}`,
    updatedAt: analysis.manifest.updatedAt,
  };
}

/** A background analysis must not undo edits saved while its request was running. */
export function preserveAuthoredCharacterRuntime(analysis: NovelStoryAnalysis, current?: NovelStoryAnalysis): NovelStoryAnalysis {
  if (!current) return analysis;
  return mergeStoryAnalysisDelta({
    ...analysis,
    stateVersion: Math.max(analysis.stateVersion, current.stateVersion),
    characterStates: current.characterStates.filter((state) => state.locked),
    relationships: current.relationships.filter((relation) => relation.locked),
  }, {
    characters: [], worldFacts: [], timeline: [], plotThreads: [], hooks: [], summaries: [],
    characterStates: analysis.characterStates.map((state) => ({ ...state, locked: false })),
    relationships: analysis.relationships,
    styleProfile: analysis.styleProfile,
  }, analysis.lastAnalyzedChapter, analysis.manifest.updatedAt);
}
