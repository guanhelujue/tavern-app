import {
  LEGACY_NOVEL_LORE_SUMMARY_LENGTH,
  MAX_NOVEL_LORE_SUMMARY_LENGTH,
  NOVEL_LORE_TYPE_LABELS,
  SYSTEM_NOVEL_LORE_COLLECTIONS,
  getSystemLoreCollectionId,
  isNovelLoreTypeId,
  type NovelLoreCollection,
  type NovelLoreTypeId,
} from '@/constants/novel-lore';
import type { LoreSelectionRecord, Novel, NovelLoreEntry, WorldbookEntry } from '@/types/tavern';
import { asString, generateId, normalizeAliases } from '@/utils/helpers';

import { estimateWritingTextTokens } from '@/domain/novel-writing-budget';

export function getLoreActivationMode(entry: Pick<NovelLoreEntry, 'type' | 'activationMode'>) {
  return entry.activationMode ?? (entry.type === 'item' ? 'reference' : 'keyword');
}

const createLoreId = () => generateId('lore');

export function getStoryLoreSource(entry: NovelLoreEntry) {
  const source = entry.provenance;
  if (!source || typeof source !== 'object'
    || !('kind' in source) || source.kind !== 'story-analysis'
    || !('sourceFactId' in source) || typeof source.sourceFactId !== 'string' || !source.sourceFactId.trim()
    || !('sourceChapter' in source) || typeof source.sourceChapter !== 'number'
    || !Number.isSafeInteger(source.sourceChapter) || source.sourceChapter < 0) return undefined;
  return { factId: source.sourceFactId, chapter: source.sourceChapter };
}

export function createEmptyLoreEntry(
  type: NovelLoreTypeId = 'lore',
  collectionId?: string,
): NovelLoreEntry {
  const timestamp = new Date().toISOString();
  return {
    id: createLoreId(),
    type,
    ...(collectionId ? { collectionId } : {}),
    name: '',
    aliases: [],
    content: '',
    enabled: true,
    updatedAt: timestamp,
  };
}

export function normalizeLoreEntry(
  item: Partial<NovelLoreEntry> | null | undefined,
  index = 0,
): NovelLoreEntry {
  const id = asString(item?.id) || `lore-legacy-${index}`;
  const type: NovelLoreTypeId = isNovelLoreTypeId(item?.type) ? item.type : 'custom';
  const content = asString(item?.content);
  const origin = item?.expansionOrigin;
  const aiSummary = item?.aiSummary && typeof item.aiSummary === 'object'
    ? {
      text: asString(item.aiSummary.text),
      sourceHash: asString(item.aiSummary.sourceHash),
    }
    : undefined;

  return {
    id,
    type,
    ...(asString(item?.collectionId) ? { collectionId: asString(item?.collectionId) } : {}),
    name: asString(item?.name),
    aliases: normalizeAliases(item?.aliases),
    content,
    ...(aiSummary ? { aiSummary } : {}),
    ...(typeof item?.summaryError === 'string' && item.summaryError.trim() ? { summaryError: item.summaryError.trim() } : {}),
    ...(origin && asString(origin.batchId).trim() && asString(origin.brief).trim()
      ? { expansionOrigin: { batchId: origin.batchId, brief: origin.brief } } : {}),
    ...(item?.activationMode === 'keyword' || item?.activationMode === 'constant' || item?.activationMode === 'reference'
      ? { activationMode: item.activationMode } : {}),
    ...(typeof item?.priority === 'number' && Number.isFinite(item.priority) ? { priority: item.priority } : {}),
    enabled: item?.enabled !== false,
    ...(typeof item?.stale === 'boolean' ? { stale: item.stale } : {}),
    ...(Array.isArray(item?.sourceEventIds) ? { sourceEventIds: [...item.sourceEventIds] } : {}),
    ...(typeof item?.stateVersion === 'number' ? { stateVersion: item.stateVersion } : {}),
    ...(typeof item?.confidence === 'number' ? { confidence: item.confidence } : {}),
    ...(typeof item?.locked === 'boolean' ? { locked: item.locked } : {}),
    ...(item?.provenance !== undefined ? { provenance: item.provenance } : {}),
    updatedAt: asString(item?.updatedAt),
  };
}

function hashLoreSource(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `lore-source-fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildLoreSummarySourceHash(
  entry: Pick<NovelLoreEntry, 'type' | 'name' | 'aliases' | 'content'>,
): string {
  return hashLoreSource(JSON.stringify([entry.type, entry.name.trim(), normalizeAliases(entry.aliases), entry.content.trim()]));
}

export type LoreSummaryStatus = 'ready' | 'missing' | 'stale' | 'too-long';

export function getLoreSummaryStatus(entry: NovelLoreEntry): LoreSummaryStatus {
  if (!entry.content.trim()) return 'missing';
  const summary = entry.aiSummary;
  if (!summary) {
    return entry.content.trim() && entry.content.length <= LEGACY_NOVEL_LORE_SUMMARY_LENGTH
      ? 'ready'
      : 'missing';
  }

  if (summary.text.length > MAX_NOVEL_LORE_SUMMARY_LENGTH) return 'too-long';
  if (!summary.text.trim()) return 'missing';
  if (summary.sourceHash !== buildLoreSummarySourceHash(entry)) return 'stale';
  return 'ready';
}

export function getLorePromptContent(entry: NovelLoreEntry): string {
  const status = getLoreSummaryStatus(entry);
  if (status === 'ready') return entry.aiSummary ? entry.aiSummary.text.trim() : entry.content.trim();
  // Long entries remain useful while a background summary is pending or has
  // failed. Keep the deterministic prefix small enough for prompt matching.
  if (entry.content.trim()) return entry.content.trim().slice(0, LEGACY_NOVEL_LORE_SUMMARY_LENGTH);
  return '';
}

export function getWorldOverviewSegments(...sourceTexts: string[]): Set<string> {
  const segments = new Set<string>();
  for (const source of sourceTexts.filter(Boolean)) {
    segments.add(source.trim());
    for (const paragraph of source.split(/\r?\n/u)) {
      segments.add(paragraph.trim());
      for (const sentence of paragraph.match(/.+?(?:[。！？]+|[.!?]+(?=\s|$)|$)/gu) ?? []) {
        segments.add(sentence.trim());
      }
    }
  }
  segments.delete('');
  return segments;
}

/**
 * Decide whether a rendered world entry can be omitted after retrieval. A
 * duplicate still carries useful identity when its name/alias is not present
 * in the body, and story-derived records must remain available as evidence.
 */
export function shouldSuppressWorldLoreEntry(
  entry: NovelLoreEntry,
  overviewSegments: ReadonlySet<string>,
  renderedText = getLorePromptContent(entry),
): boolean {
  return entry.type === 'world' && !getStoryLoreSource(entry)
    && overviewSegments.has(renderedText.trim())
    && [entry.name, ...entry.aliases].every(name => renderedText.includes(name));
}

export function normalizeLoreCollection(
  item: Partial<NovelLoreCollection> | null | undefined,
  index = 0,
): NovelLoreCollection | null {
  const name = asString(item?.name).trim().slice(0, 28);
  if (!name) {
    return null;
  }

  const rawId = asString(item?.id).trim();
  const id = rawId || `atlas-custom-${index}`;
  if (SYSTEM_NOVEL_LORE_COLLECTIONS.some((collection) => collection.id === id)) {
    return null;
  }

  return {
    id,
    name,
    description: asString(item?.description).trim().slice(0, 80),
    defaultType: isNovelLoreTypeId(item?.defaultType) ? item.defaultType : 'custom',
  };
}

export function ensureNovelLoreCollections(
  collections: NovelLoreCollection[] | null | undefined,
): NovelLoreCollection[] {
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  return (Array.isArray(collections) ? collections : [])
    .map((item, index) => normalizeLoreCollection(item, index))
    .filter((item): item is NovelLoreCollection => Boolean(item))
    .filter((item) => {
      const nameKey = item.name.toLocaleLowerCase();
      if (seenIds.has(item.id) || seenNames.has(nameKey)) {
        return false;
      }
      seenIds.add(item.id);
      seenNames.add(nameKey);
      return true;
    });
}

export function normalizeHiddenLoreCollectionIds(value: unknown): string[] {
  const knownIds = new Set(
    SYSTEM_NOVEL_LORE_COLLECTIONS.map((collection) => collection.id),
  );
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((id) => knownIds.has(id)))];
}

export function getNovelLoreCollections(
  collections: NovelLoreCollection[] | null | undefined,
  hiddenIds: readonly string[] = [],
): NovelLoreCollection[] {
  const hidden = new Set(normalizeHiddenLoreCollectionIds(hiddenIds));
  return [
    ...SYSTEM_NOVEL_LORE_COLLECTIONS.filter((collection) => !hidden.has(collection.id)),
    ...ensureNovelLoreCollections(collections),
  ];
}

export function resolveLoreCollectionId(
  entry: Pick<NovelLoreEntry, 'type' | 'collectionId'>,
  collections: readonly NovelLoreCollection[],
): string | undefined {
  if (entry.collectionId && collections.some((collection) => collection.id === entry.collectionId)) {
    return entry.collectionId;
  }
  const defaultId = getSystemLoreCollectionId(entry.type);
  if (collections.some((collection) => collection.id === defaultId)) return defaultId;
  return collections.find((collection) => collection.id === 'atlas-custom')?.id
    ?? collections[0]?.id;
}

export function prepareLoreCollectionRemoval(
  novel: Pick<Novel, 'loreEntries' | 'loreCollections' | 'hiddenLoreCollectionIds' | 'loreMaps'>,
  collectionId: string,
  mode: 'delete' | 'move' = 'delete',
): Pick<Novel, 'loreEntries' | 'loreCollections' | 'hiddenLoreCollectionIds' | 'loreMaps'> {
  const id = collectionId.trim();
  const customCollections = ensureNovelLoreCollections(novel.loreCollections);
  const visibleCollections = getNovelLoreCollections(customCollections, novel.hiddenLoreCollectionIds);
  const source = visibleCollections.find(collection => collection.id === id);
  if (!source) {
    throw new Error(`找不到分类「${id}」。`);
  }
  const isBuiltin = SYSTEM_NOVEL_LORE_COLLECTIONS.some(collection => collection.id === id);
  const loreCollections = isBuiltin ? customCollections : customCollections.filter(collection => collection.id !== id);
  const hiddenLoreCollectionIds = normalizeHiddenLoreCollectionIds(isBuiltin
    ? [...(novel.hiddenLoreCollectionIds ?? []), id] : novel.hiddenLoreCollectionIds);
  if (mode === 'move') {
    if (id === 'atlas-custom') {
      throw new Error('“未分类”不能移动到自身。');
    }
    const destination = 'atlas-custom';
    const loreEntries = (novel.loreEntries ?? []).map((entry) =>
      resolveLoreCollectionId(entry, visibleCollections) === id
        ? { ...entry, collectionId: destination }
        : entry,
    );
    // Built-in map targets remain valid when restored. An author-created category
    // has no restore path, so keep its old map as a separately readable attachment.
    const loreMaps = isBuiltin ? novel.loreMaps : novel.loreMaps?.map(map => {
      if (map.target.kind !== 'collection' || map.target.id !== id) return map;
      const attachment = { ...createEmptyLoreEntry('custom', destination), name: source.name, content: source.description, enabled: false };
      loreEntries.push(attachment);
      return { ...map, target: { kind: 'entry' as const, id: attachment.id }, scale: 'region' as const };
    });
    return { loreEntries, loreMaps, loreCollections, hiddenLoreCollectionIds: hiddenLoreCollectionIds.filter(hiddenId => hiddenId !== destination) };
  }

  const removedEntryIds = new Set((novel.loreEntries ?? [])
    .filter((entry) => resolveLoreCollectionId(entry, visibleCollections) === id)
    .map((entry) => entry.id));
  const removedMapIds = new Set((novel.loreMaps ?? [])
    .filter((map) => map.target.kind === 'collection' ? map.target.id === id : removedEntryIds.has(map.target.id))
    .map((map) => map.id));
  const loreEntries = (novel.loreEntries ?? []).filter((entry) => !removedEntryIds.has(entry.id));
  const loreMaps = Array.isArray(novel.loreMaps)
    ? novel.loreMaps.filter((map) =>
      !(map.target.kind === 'collection' && map.target.id === id)
      && !(map.target.kind === 'entry' && removedEntryIds.has(map.target.id))
    ).map((map) => map.parentMapId && removedMapIds.has(map.parentMapId)
      ? { ...map, parentMapId: undefined }
      : map)
    : novel.loreMaps;
  return { loreEntries, loreCollections, hiddenLoreCollectionIds,
    loreMaps: loreMaps?.filter(map => !map.uri.startsWith('atlas-parent:') || !removedMapIds.has(map.uri.slice('atlas-parent:'.length)))
      .map(map => map.pins?.some(pin => removedEntryIds.has(pin.entryId))
        ? { ...map, pins: map.pins.filter(pin => !removedEntryIds.has(pin.entryId)) } : map) };
}

export function ensureNovelLoreEntries(
  novel: Pick<Novel, 'loreEntries'> | { loreEntries?: NovelLoreEntry[] | null },
): NovelLoreEntry[] {
  const raw = Array.isArray(novel.loreEntries) ? novel.loreEntries : [];
  return raw.map((item, index) => normalizeLoreEntry(item, index));
}

export function getLoreTriggerKeys(entry: Pick<NovelLoreEntry, 'name' | 'aliases'>): string[] {
  const keys = [entry.name, ...entry.aliases]
    .map((item) => item.trim())
    .filter(Boolean);
  return keys.filter((item, index, list) =>
    list.findIndex((other) => other.toLowerCase() === item.toLowerCase()) === index,
  );
}

export function formatLoreInjectContent(entry: NovelLoreEntry): string {
  const name = entry.name.trim() || '未命名';
  const typeLabel = NOVEL_LORE_TYPE_LABELS[entry.type] ?? '设定';
  const content = getLorePromptContent(entry);
  return [`【设定·${typeLabel}·${name}】`, content].filter(Boolean).join('\n');
}

/**
 * Convert novel lore entries into worldbook entries
 * so they only inject when mentioned.
 */
export function loreEntriesToWorldbookEntries(
  entries: NovelLoreEntry[],
): WorldbookEntry[] {
  const timestamp = new Date().toISOString();

  return entries
    .filter(
      (item) =>
        getLoreActivationMode(item) !== 'reference' &&
        item.enabled !== false && item.stale !== true && item.name.trim() && getLorePromptContent(item),
    )
    .map((item) => {
      const keys = getLoreTriggerKeys(item);
      return {
        id: `novel-lore-${item.id}`,
        keys,
        priority: item.priority,
        constant: getLoreActivationMode(item) === 'constant',
        content: formatLoreInjectContent(item),
        enabled: true,
        createdAt: item.updatedAt || timestamp,
        updatedAt: item.updatedAt || timestamp,
      } satisfies WorldbookEntry;
    })
    .filter((item) => item.keys.length > 0);
}

export function selectNovelLore(entries: readonly NovelLoreEntry[], query: string, budgetTokens = 2400) {
  const needle = query.toLowerCase();
  const selected: { entry: NovelLoreEntry; content: string }[] = [];
  const records: LoreSelectionRecord[] = [];
  let remaining = budgetTokens;
  for (const entry of [...entries].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))) {
    const mode = getLoreActivationMode(entry);
    if (!entry.enabled || !entry.name.trim() || mode === 'reference') continue;
    const hit = mode === 'constant' ? undefined : getLoreTriggerKeys(entry).find(key => needle.includes(key.toLowerCase()));
    if (!hit && mode !== 'constant') continue;
    const content = formatLoreInjectContent(entry);
    const cost = estimateWritingTextTokens(content + '\n\n');
    const skipped = entry.stale ? '设定待核实' : cost > remaining ? '超出设定预算' : '';
    records.push({ id: entry.id, name: entry.name, included: !skipped, reason: skipped || (hit ? '命中「' + hit + '」' : '常驻设定') });
    if (!skipped) {
      remaining -= cost;
      selected.push({ entry, content });
    }
  }
  return { selected, records };
}

export function buildAuditWorldContext(novel: Pick<Novel, 'worldEra' | 'gameRules' | 'loreEntries'>, query: string, throughChapter: number) {
  const entries = ensureNovelLoreEntries(novel).filter(entry => (getStoryLoreSource(entry)?.chapter ?? 0) <= throughChapter);
  return [
    novel.gameRules?.trim() && '【作者硬规则】\n' + novel.gameRules.trim(),
    novel.worldEra?.trim() && '【时代背景】\n' + novel.worldEra.trim(),
    ...selectNovelLore(entries, query).selected.map(match => match.content),
  ].filter(Boolean).join('\n\n');
}

/** Short roster for optional core hint (names only). */
export function formatLoreRosterForCore(novel: Pick<Novel, 'loreEntries'>): string {
  const names = ensureNovelLoreEntries(novel)
    .filter((item) => getLoreActivationMode(item) !== 'reference' && item.enabled !== false && item.stale !== true && item.name.trim() && getLorePromptContent(item))
    .map((item) => item.name.trim());

  if (names.length === 0) {
    return '';
  }

  return `【设定名录】${names.join('、')}\n（详细设定在设定库中；对话提到该名称时才会带上。）`;
}
