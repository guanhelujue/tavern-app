import type { Novel, NovelCastCharacter, NovelCharacterRelationship } from '@/types/tavern';
import { resolveEffectiveCharacterRelationships } from '@/services/character-relationship-context';

export type LoreCharacterSource = Pick<Novel, 'cast' | 'novelStoryAnalysis'>;

const MAX_CONTEXT_CHARS = 3000;
const MAX_CHARACTERS = 8;

function key(value: string) {
  return value.trim().toLocaleLowerCase();
}

function compact(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function names(character: Pick<NovelCastCharacter, 'id' | 'name' | 'aliases'>) {
  return [character.id, character.name, ...(character.aliases ?? [])].filter(Boolean);
}

function matches(value: string, query: string) {
  const normalized = key(value);
  return Boolean(normalized && query.includes(normalized));
}

function relationshipTouches(character: NovelCastCharacter, relation: NovelCharacterRelationship) {
  const own = new Set(names(character).map(key));
  return own.has(key(relation.fromCharacter)) || own.has(key(relation.toCharacter));
}

function currentIdentity(character: NovelCastCharacter, source: LoreCharacterSource) {
  const analysis = source.novelStoryAnalysis;
  if (!analysis) return '';
  const storyIds = new Set(
    analysis.characters
      .filter((item) => !item.stale && names(character).some((name) =>
        [item.id, item.canonicalId ?? '', item.name, ...(item.aliases ?? [])].some((candidate) => key(candidate) === key(name)),
      ))
      .flatMap((item) => [item.id, item.canonicalId ?? '', item.name, ...(item.aliases ?? [])].filter(Boolean).map(key)),
  );
  const characterKeys = new Set(names(character).map(key));
  const state = analysis.characterStates
    .filter((item) => !item.stale && item.locked && (characterKeys.has(key(item.characterId)) || storyIds.has(key(item.characterId))))
    .sort((left, right) => right.atChapter - left.atChapter)[0];
  return state?.identity?.trim() || '';
}

function effectiveRelations(source: LoreCharacterSource) {
  const cast = source.cast ?? [];
  const analysis = source.novelStoryAnalysis;
  const dynamicRelations = (analysis?.relationships ?? []).filter((relation) => !relation.stale && (relation.locked === true || relation.deleted === true));
  return resolveEffectiveCharacterRelationships(cast, dynamicRelations, {
    storyCharacters: analysis?.characters,
  }).filter((relation) => relation.id.startsWith('card:') || relation.locked === true);
}

function relationText(relation: NovelCharacterRelationship) {
  return `${relation.fromCharacter}—${relation.relation}→${relation.toCharacter}${relation.description ? `：${relation.description}` : ''}`;
}

/** Build compact, public-only saved-character context for lore generation. */
export function buildLoreCharacterContext({
  source,
  query,
  focusKeys = [],
}: {
  source?: LoreCharacterSource;
  query: string;
  focusKeys?: string[];
}): string {
  if (!source?.cast?.length) return '';
  const normalizedQuery = key(query);
  const normalizedFocus = focusKeys.map(key).filter((value) => value.length >= 2);
  const relations = effectiveRelations(source);
  const ranked = source.cast.map((character, index) => {
    const identity = currentIdentity(character, source);
    const publicValues = [
      character.name,
      ...(character.aliases ?? []),
      character.profession,
      character.affiliation ?? '',
      character.birthplace ?? '',
      character.background,
      character.dossierV2?.public.residence ?? '',
      identity,
    ].filter(Boolean);
    const directRelations = relations.filter((relation) => relationshipTouches(character, relation));
    const relationValues = directRelations.flatMap((relation) => [
      relation.fromCharacter,
      relation.toCharacter,
      relation.relation,
      relation.description,
    ]);
    const nameHit = normalizedQuery.length > 0 && names(character).some((value) => matches(value, normalizedQuery));
    const focusHit = normalizedFocus.some((focus) => [...publicValues, ...relationValues].some((value) => key(value).includes(focus)));
    const locationHit = [character.affiliation, character.birthplace, character.dossierV2?.public.residence]
      .filter((value): value is string => Boolean(value?.trim()))
      .some((value) => normalizedQuery.includes(key(value)));
    return { character, identity, index, rank: nameHit ? 3 : locationHit ? 2 : focusHit ? 1 : 0, selected: nameHit || focusHit || locationHit };
  }).filter((item) => item.selected).sort((left, right) => right.rank - left.rank || left.index - right.index);
  const selected = ranked.slice(0, MAX_CHARACTERS);
  if (!selected.length) return '';

  const lines = ['【相关已建档人物事实】'];
  const emittedRelations = new Set<string>();
  for (const { character, identity } of selected) {
    const publicParts = [
      character.aliases?.length ? `别名：${character.aliases.join('、')}` : '',
      character.profession ? `基础身份：${character.profession}` : '',
      character.affiliation ? `所属：${character.affiliation}` : '',
      character.birthplace ? `出生地：${character.birthplace}` : '',
      character.dossierV2?.public.residence ? `居住地：${character.dossierV2.public.residence}` : '',
    ].filter(Boolean).map((part) => compact(part, 120));
    const directRelations = relations
      .filter((relation) => relationshipTouches(character, relation))
      .filter((relation) => {
        const relationKey = [relation.fromCharacter, relation.toCharacter, relation.relation, relation.description].map(key).join('\u0000');
        if (emittedRelations.has(relationKey)) return false;
        emittedRelations.add(relationKey);
        return true;
      })
      .map(relationText);
    const priorityParts = [
      identity ? `当前身份：${identity}` : '',
      directRelations.length ? `关系：${directRelations.join('；')}` : '',
    ].filter(Boolean);
    const normalParts = [
      `- ${character.name || character.id}`,
      publicParts.join('｜'),
    ].filter(Boolean).join('｜');
    const backgroundPart = character.background
      ? `背景：${character.background.length > 180 ? `${character.background.slice(0, 180)}…` : character.background}`
      : '';
    const line = compact([normalParts, ...priorityParts, backgroundPart].filter(Boolean).join('｜'), 600);
    const remaining = MAX_CONTEXT_CHARS - lines.join('\n').length - 1;
    if (remaining <= 0) break;
    lines.push(compact(line, remaining));
  }
  return lines.join('\n');
}
