import type { NovelLoreEntry } from '@/types/tavern';
import { generateId } from '@/utils/helpers';
import { ensureNovelLoreEntries, getLoreSummaryStatus, getLoreTriggerKeys, getNovelLoreCollections, getStoryLoreSource, normalizeLoreEntry, resolveLoreCollectionId } from '@/utils/novel-lore';
import type { ExpansionPlan } from './collection-expansion';
import { canUseGenerationContext } from './generation-source-context';
import { buildWorldGenerationContext, type WorldGenerationSource } from './world-generation';

export function buildCollectionExpansionContext(novel: WorldGenerationSource, collectionId: string, brief: string) {
  const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
  const targetCollection = collections.find(row => row.id === collectionId);
  if (!targetCollection) throw new Error('当前分类已删除，请重新选择。');
  const world = JSON.parse(buildWorldGenerationContext(novel, brief));
  const savedLore = ensureNovelLoreEntries(novel).map(entry => ({
    id: entry.id, collectionId: resolveLoreCollectionId(entry, collections),
    type: entry.type, name: entry.name, aliases: entry.aliases,
    ...(entry.stale ? { stale: true } : { content: entry.content }),
  }));
  const reservedLoreNames = savedLore.filter(entry => entry.collectionId === collectionId)
    .flatMap(entry => [entry.name, ...entry.aliases]);
  const scopedLoreIds = savedLore.filter(entry => entry.collectionId === collectionId).map(entry => entry.id);
  return JSON.stringify({ ...world, targetCollection, authorBrief: brief, savedLore, reservedLoreNames, scopedLoreIds });
}

export function prepareCollectionExpansionPatch({ novel, plan, entries, existingTargets = [] }: {
  novel: WorldGenerationSource;
  plan: ExpansionPlan;
  entries: NovelLoreEntry[];
  existingTargets?: NovelLoreEntry[];
}): { loreEntries: NovelLoreEntry[] } {
  if (!canUseGenerationContext(plan.sourceContext, buildCollectionExpansionContext(novel, plan.collectionId, plan.brief))) {
    throw new Error('生成期间作品设定已变化，请重新规划后再保存。');
  }
  if (!entries.length) throw new Error('请先选择要保存的词条。');
  const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
  const existing = ensureNovelLoreEntries(novel);
  const originals = new Map(existing.map(entry => [entry.id, entry]));
  const targets = new Map(existingTargets.map(entry => [entry.id, entry]));
  const seeds = new Map(plan.seeds.map(seed => [seed.id, seed]));
  const selected = new Set(entries.map(entry => entry.id));
  if (originals.size !== existing.length || selected.size !== entries.length || seeds.size !== plan.seeds.length) {
    throw new Error('词条标识重复，无法确定要保存的记录。');
  }

  // Only entries actually being replaced release their names. Unselected siblings keep theirs.
  const names = new Set<string>();
  for (const old of existing) {
    if (resolveLoreCollectionId(old, collections) !== plan.collectionId || (targets.has(old.id) && selected.has(old.id))) continue;
    for (const key of getLoreTriggerKeys(old)) names.add(key.toLowerCase());
  }
  const batchId = generateId('expansion');
  const rawEntries = new Map((novel.loreEntries ?? []).filter(entry => entry?.id).map(entry => [entry.id, entry]));
  const loreEntries = new Map(existing.map(entry => [entry.id, rawEntries.get(entry.id) ?? entry]));
  for (const entry of entries) {
    const seed = seeds.get(entry.id);
    if (!entry.id.trim() || !seed || seed.name.trim() !== entry.name || seed.type !== entry.type
      || !entry.name.trim() || !entry.content.trim() || entry.collectionId !== plan.collectionId
      || (entry.type !== 'item' && (!entry.aiSummary || getLoreSummaryStatus(entry) !== 'ready'))) {
      throw new Error('待保存档案与已选词条不一致，或摘要未就绪。');
    }
    const previous = originals.get(entry.id);
    const target = targets.get(entry.id);
    if (target || previous) {
      if (!target || !previous || previous.type !== entry.type || resolveLoreCollectionId(previous, collections) !== plan.collectionId) {
        throw new Error('重做目标与当前分类或原词条不一致。');
      }
      if (previous.locked) throw new Error('选中的词条已锁定。');
      const snapshot = normalizeLoreEntry(target);
      if (JSON.stringify(snapshot) !== JSON.stringify(previous)) {
        throw new Error('选中的词条已变化，请重新选择。');
      }
    }
    for (const key of getLoreTriggerKeys(entry)) {
      if (names.has(key.toLowerCase())) throw new Error(`当前分类已有名称或别名「${key}」，请修改后再保存。`);
      names.add(key.toLowerCase());
    }
    const expansionOrigin = previous?.expansionOrigin ?? { batchId, brief: [plan.brief, ...(plan.followUps ?? [])].join('\n') };
    if (previous) {
      loreEntries.set(entry.id, {
        ...previous, id: entry.id, collectionId: plan.collectionId,
        name: entry.name, aliases: entry.aliases, content: entry.content, aiSummary: entry.aiSummary,
        ...(getStoryLoreSource(previous) ? { provenance: 'author' } : {}),
        ...(previous.stale ? { stale: false } : {}), updatedAt: entry.updatedAt, expansionOrigin,
      });
    } else {
      loreEntries.set(entry.id, { ...entry, expansionOrigin });
    }
  }
  return { loreEntries: [...loreEntries.values()] };
}
