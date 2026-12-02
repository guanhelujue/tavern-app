import type {
  NovelCastCharacter,
  NovelCharacterRelationship,
  NovelStoryCharacter,
} from '@/types/tavern';

function normalized(value: string) {
  return value.trim().toLocaleLowerCase();
}

function characterKeys(character: Pick<NovelCastCharacter, 'id' | 'name' | 'aliases'>) {
  return [character.id, character.name, ...(character.aliases ?? [])].filter(Boolean).map((value) => normalized(value));
}

/**
 * Resolve one effective relationship stream for prompt assembly.
 * Story-state relations win over the card's initial relation for the same direction.
 */
export function resolveEffectiveCharacterRelationships(
  cast: NovelCastCharacter[],
  dynamicRelations: NovelCharacterRelationship[] = [],
  options: { includeStaticFallback?: boolean; relevantNames?: readonly string[]; storyCharacters?: readonly NovelStoryCharacter[]; maxChapter?: number } = {},
): NovelCharacterRelationship[] {
  const identity = new Map<string, string>();
  for (const character of cast) {
    const name = character.name.trim() || character.id;
    identity.set(normalized(character.id), name);
    identity.set(normalized(name), name);
    for (const alias of character.aliases ?? []) identity.set(normalized(alias), name);
  }
  for (const story of options.storyCharacters ?? []) {
    const target = cast.find((candidate) => characterKeys(candidate).some((key) => [story.id, story.canonicalId, story.name, ...(story.aliases ?? [])]
      .filter(Boolean).map((value) => normalized(value!)).includes(normalized(key))));
    if (!target) continue;
    for (const key of [story.id, story.canonicalId, story.name, ...(story.aliases ?? [])].filter(Boolean)) {
      identity.set(normalized(key!), target.name.trim() || target.id);
    }
  }
  const canonical = (value: string) => identity.get(normalized(value)) ?? value.trim();
  const pairKey = (from: string, to: string) => `${normalized(canonical(from))}->${normalized(canonical(to))}`;

  const relevant = options.relevantNames?.map(normalized).filter(Boolean);
  const isRelevant = (relation: NovelCharacterRelationship) => {
    if (relevant) {
      if (!relevant.length) return false;
    } else return true;
    return [relation.fromCharacter, relation.toCharacter]
      .map((value) => normalized(canonical(value)))
      .every((name) => relevant.includes(name));
  };
  const latestByPair = new Map<string, NovelCharacterRelationship>();
  for (const relation of dynamicRelations.filter((item) => !item.stale && (options.maxChapter === undefined || item.atChapter <= options.maxChapter) && isRelevant(item))) {
    const key = pairKey(relation.fromCharacter, relation.toCharacter);
    const prior = latestByPair.get(key);
    const replace = !prior
      || (relation.locked && !prior.locked)
      || (relation.locked === prior.locked && relation.atChapter >= prior.atChapter);
    if (replace) latestByPair.set(key, relation);
  }
  const liveDynamic = [...latestByPair.values()]
    .filter((relation) => !relation.deleted)
    .map((relation) => ({
      ...relation,
      fromCharacter: canonical(relation.fromCharacter),
      toCharacter: canonical(relation.toCharacter),
    }));
  const dynamicPairs = new Set([...latestByPair.values()].map((relation) => pairKey(
    relation.fromCharacter,
    relation.toCharacter,
  )));
  const staticRelations = options.includeStaticFallback === false
    ? []
    : cast.flatMap((character) => (character.relations ?? []).flatMap((relation) => {
    const target = relation.targetCastId
      ? cast.find((candidate) => candidate.id === relation.targetCastId)?.name ?? relation.targetName
      : relation.targetName;
    if (!character.name.trim() || !target.trim() || !relation.label.trim()) return [];
    const staticPair = { fromCharacter: character.name, toCharacter: target } as NovelCharacterRelationship;
    if (!isRelevant(staticPair)) return [];
    if (dynamicPairs.has(pairKey(character.name, target))) return [];
    return [{
      id: `card:${character.id}:${relation.id}`,
      fromCharacter: character.name,
      toCharacter: target,
      relation: relation.label,
      description: ['初始关系', relation.note?.trim()].filter(Boolean).join('；'),
      atChapter: 0,
    } satisfies NovelCharacterRelationship];
      }));

  return [...liveDynamic, ...staticRelations];
}
