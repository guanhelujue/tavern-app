import { describe, expect, it } from 'vitest';

import type { NovelLoreEntry } from '@/types/tavern';
import type { NovelMapRecord } from '@/types/novel-map';
import { normalizeNovelMaps } from '@/utils/novel-maps';
import { SYSTEM_NOVEL_LORE_COLLECTIONS } from '@/constants/novel-lore';
import {
  buildLoreSummarySourceHash,
  formatLoreRosterForCore,
  getLorePromptContent,
  getLoreSummaryStatus,
  getWorldOverviewSegments,
  shouldSuppressWorldLoreEntry,
  loreEntriesToWorldbookEntries,
  normalizeLoreEntry,
  getNovelLoreCollections,
  prepareLoreCollectionRemoval,
  resolveLoreCollectionId,
  selectNovelLore,
} from './novel-lore';

const entry = (patch: Partial<NovelLoreEntry>): NovelLoreEntry => ({
  id: patch.id ?? 'entry', type: 'location', name: '雾港', aliases: ['海雾港'],
  content: '北岸贸易港。', enabled: true, updatedAt: '', ...patch,
});

describe('novel lore automatic retrieval boundaries', () => {
  it('ranks matched and constant records together and reports excluded matches', () => {
    const rows = [
      entry({ id: 'constant', activationMode: 'constant', priority: 10, name: '规则', content: '禁航' }),
      entry({ id: 'item', type: 'item', activationMode: 'keyword', priority: 9, name: '罗盘' }),
      entry({ id: 'stale', stale: true }), entry({ id: 'long', content: '长'.repeat(201) }),
      entry({ id: 'budget', content: '字'.repeat(100) }), entry({ id: 'ref', type: 'item' }),
    ].map((row, i) => normalizeLoreEntry(row, i));
    const result = selectNovelLore(rows, '雾港的罗盘', 64);
    expect(result.selected.map(row => row.entry.id)).toEqual(['constant', 'item']);
    expect(result.records.filter(row => !row.included).map(row => row.reason))
      .toEqual(['设定待核实', '超出设定预算', '超出设定预算']);
    expect(selectNovelLore(rows, '').selected.map(row => row.entry.id)).toEqual(['constant']);
  });
  it('only matches complete background text with its original meaning and punctuation', () => {
    const source = '潮汐倒流。能通航吗？\n\n潮差为 3.14 米。';
    const overview = getWorldOverviewSegments(source);
    expect(overview.has(source)).toBe(true);
    expect(overview.has('潮汐倒流。')).toBe(true);
    expect(overview.has('能通航吗？')).toBe(true);
    expect(overview.has('能通航吗。')).toBe(false);
    expect(overview.has('潮差为 3.')).toBe(false);
    expect(overview.has('倒流。')).toBe(false);
    expect(overview.has('潮汐倒流。代价是每次只能持续一刻钟。')).toBe(false);
  });

  it('keeps names, aliases and story evidence that the background does not convey', () => {
    const duplicate = entry({ type: 'world', name: '潮汐倒流', aliases: [], content: '能力体系：潮汐倒流。' });
    const overview = getWorldOverviewSegments(duplicate.content);
    expect(shouldSuppressWorldLoreEntry(duplicate, overview)).toBe(true);
    expect(shouldSuppressWorldLoreEntry({ ...duplicate, name: '潮汐规则' }, overview)).toBe(false);
    expect(shouldSuppressWorldLoreEntry({ ...duplicate, aliases: ['逆潮'] }, overview)).toBe(false);
    expect(shouldSuppressWorldLoreEntry({ ...duplicate, provenance: { kind: 'story-analysis', sourceFactId: 'fact-1', sourceChapter: 1 } }, overview)).toBe(false);
    expect(shouldSuppressWorldLoreEntry(duplicate, new Set())).toBe(false);
  });

  it('round-trips long dossiers without truncation and preserves provenance metadata', () => {
    const content = '完整档案'.repeat(100);
    const normalized = normalizeLoreEntry({
      ...entry({ content }),
      aiSummary: { text: '旧摘要', sourceHash: 'old-hash' },
      provenance: 'author', sourceEventIds: ['event-1'], stateVersion: 3,
      confidence: 0.8, locked: true, stale: true,
    });
    expect(normalized.content).toBe(content);
    expect(normalized.aiSummary).toEqual({ text: '旧摘要', sourceHash: 'old-hash' });
    expect(normalized.provenance).toBe('author');
    expect(normalized.sourceEventIds).toEqual(['event-1']);
    expect(normalized.stateVersion).toBe(3);
    expect(normalized.confidence).toBe(0.8);
    expect(normalized.locked).toBe(true);
    expect(normalized.stale).toBe(true);
  });

  it('injects a fresh summary without exposing the full dossier', () => {
    const longContent = '完整档案'.repeat(100);
    const base = entry({ content: longContent });
    const item = { ...base, aiSummary: { text: '摘要事实', sourceHash: buildLoreSummarySourceHash(base) } };
    expect(getLoreSummaryStatus(item)).toBe('ready');
    expect(getLorePromptContent(item)).toBe('摘要事实');
    expect(loreEntriesToWorldbookEntries([item])[0]?.content).not.toContain(longContent);
  });

  it('does not inject a summary after the source dossier changes', () => {
    const base = entry({ content: '原始档案' });
    const item = { ...base, content: '修改后的完整档案', aiSummary: { text: '旧摘要', sourceHash: buildLoreSummarySourceHash(base) } };
    expect(getLoreSummaryStatus(item)).toBe('stale');
    expect(getLorePromptContent(item)).toBe(item.content.slice(0, 200));
    expect(loreEntriesToWorldbookEntries([item])[0]?.content).toContain(item.content.slice(0, 200));
  });

  it('keeps legacy short records usable but never falls back to a long dossier', () => {
    const legacy = entry({ content: '旧版短设定' });
    const longLegacy = entry({ content: '长档案'.repeat(100) });
    expect(getLoreSummaryStatus(legacy)).toBe('ready');
    expect(getLorePromptContent(legacy)).toBe('旧版短设定');
    expect(getLoreSummaryStatus(longLegacy)).toBe('missing');
    expect(getLorePromptContent(longLegacy)).toBe(longLegacy.content.slice(0, 200));
  });

  it('does not fall back when an explicit summary is missing or too long', () => {
    const base = entry({ content: '已有档案' });
    for (const [text, expected] of [['', 'missing'], ['字'.repeat(601), 'too-long']] as const) {
      const item = { ...base, aiSummary: { text, sourceHash: buildLoreSummarySourceHash(base) } };
      expect(getLoreSummaryStatus(item)).toBe(expected);
      expect(loreEntriesToWorldbookEntries([item])).toHaveLength(1);
    }
  });

  it('keeps a summary current through whitespace normalization but detects changed aliases', () => {
    const base = entry({ name: ' 雾港 ', aliases: [' 海雾港 ', '海雾港'], content: ' 档案正文 ' });
    const item = { ...base, aiSummary: { text: '摘要', sourceHash: buildLoreSummarySourceHash(base) } };
    expect(getLoreSummaryStatus(normalizeLoreEntry(item))).toBe('ready');
    expect(getLoreSummaryStatus({ ...item, aliases: ['新港'] })).toBe('stale');
  });

  it('keeps items out of automatic worldbook injection while retaining other active entries', () => {
    const result = loreEntriesToWorldbookEntries([
      { ...entry({ id: 'location', type: 'location' }), aiSummary: { text: '摘要', sourceHash: buildLoreSummarySourceHash(entry({ id: 'location', type: 'location' })) } },
      entry({ id: 'item', type: 'item', name: '断潮剑' }),
      entry({ id: 'disabled', enabled: false, name: '禁用港' }),
      entry({ id: 'stale', stale: true, name: '旧港' }),
    ]);
    expect(result.map((item) => item.id)).toEqual(['novel-lore-location']);
  });

  it('does not expose item names through the compact roster either', () => {
    const location = entry({ id: 'location', type: 'location', name: '雾港' });
    const freshLocation = { ...location, aiSummary: { text: '摘要', sourceHash: buildLoreSummarySourceHash(location) } };
    expect(formatLoreRosterForCore({ loreEntries: [
      entry({ id: 'item', type: 'item', name: '断潮剑' }),
      freshLocation,
    ] })).toContain('雾港');
    expect(formatLoreRosterForCore({ loreEntries: [entry({ type: 'item', name: '断潮剑' })] })).toBe('');
  });

  it('can hide any builtin category, including the catchall', () => {
    const visible = getNovelLoreCollections([], ['atlas-world', 'atlas-custom', 'unknown']);
    expect(visible.map((collection) => collection.id)).not.toContain('atlas-world');
    expect(visible.map((collection) => collection.id)).not.toContain('atlas-custom');
    expect(resolveLoreCollectionId({ type: 'world' }, visible)).toBe(visible[0].id);
  });

  it('deletes builtin collection records while preserving unrelated archives and summaries', () => {
    const survivor = { ...entry({ id: 'location-entry', type: 'location' }), aiSummary: { text: '保留的摘要', sourceHash: 'hash' } };
    const maps: NovelMapRecord[] = [
      { id: 'atlas-map', target: { kind: 'collection', id: 'atlas-world' }, scale: 'atlas', uri: 'atlas', prompt: '', sourceHash: '', model: 'local', updatedAt: '' },
      { id: 'world-map', target: { kind: 'entry', id: 'world-entry' }, scale: 'region', uri: 'world', prompt: '', sourceHash: '', parentMapId: 'atlas-map', model: 'local', updatedAt: '' },
      { id: 'survivor-map', target: { kind: 'entry', id: 'location-entry' }, scale: 'city', uri: 'survivor', prompt: '', sourceHash: '', model: 'local', updatedAt: '' },
      { id: 'cross-map', target: { kind: 'entry', id: 'other-category-entry' }, scale: 'city', uri: 'cross', prompt: '', sourceHash: '', parentMapId: 'atlas-map', model: 'local', updatedAt: '' },
    ];
    const source = {
      loreEntries: [{ ...entry({ id: 'world-entry', type: 'world', collectionId: undefined }), aiSummary: { text: '摘要', sourceHash: 'hash' } }, survivor],
      loreCollections: [],
      hiddenLoreCollectionIds: [],
      loreMaps: maps,
    };
    const result = prepareLoreCollectionRemoval(source, 'atlas-world');
    expect(result.loreEntries).toEqual([survivor]);
    expect(source.loreEntries).toHaveLength(2);
    expect(result.hiddenLoreCollectionIds).toEqual(['atlas-world']);
    expect(result.loreMaps).toEqual([maps[2], { ...maps[3], parentMapId: undefined }]);
  });

  it('deletes only selected records and refuses unknown collections', () => {
    const source = {
      loreEntries: [entry({ id: 'keep', collectionId: 'custom-a' }), entry({ id: 'drop', collectionId: 'custom-a' }), entry({ id: 'other', collectionId: 'custom-b' })],
      loreCollections: [
        { id: 'custom-a', name: '甲', description: '', defaultType: 'lore' as const },
        { id: 'custom-b', name: '乙', description: '', defaultType: 'lore' as const },
      ],
      hiddenLoreCollectionIds: [],
    };
    const result = prepareLoreCollectionRemoval(source, 'custom-a');
    expect(result.loreEntries.map((item) => item.id)).toEqual(['other']);
    expect(result.loreCollections?.map((item) => item.id)).toEqual(['custom-b']);
    expect(() => prepareLoreCollectionRemoval(source, 'missing')).toThrow('找不到');
  });

  it('moves entries to the catchall without losing ids, provenance, summaries, or maps', () => {
    const moved = {
      ...entry({ id: 'move-me', type: 'lore', collectionId: 'custom-a', provenance: 'author', aiSummary: { text: '摘要', sourceHash: 'hash' } }),
      locked: true,
    };
    const map: NovelMapRecord = { id: 'custom-map', target: { kind: 'collection', id: 'custom-a' }, scale: 'atlas', uri: 'map', prompt: 'p', sourceHash: 'h', model: 'local', updatedAt: 't', pins: [{ entryId: 'move-me', x: 0.3, y: 0.4 }] };
    const source = {
      loreEntries: [moved],
      loreCollections: [{ id: 'custom-a', name: '临时分类', description: '', defaultType: 'custom' as const }],
      hiddenLoreCollectionIds: [],
      loreMaps: [map, { ...map, id: 'catchall-map', target: { kind: 'collection' as const, id: 'atlas-custom' } }],
    };
    const result = prepareLoreCollectionRemoval(source, 'custom-a', 'move');
    expect(result.loreEntries).toHaveLength(2);
    expect(result.loreEntries[0]).toEqual({ ...moved, collectionId: 'atlas-custom' });
    expect(result.loreEntries[1]).toMatchObject({ collectionId: 'atlas-custom', name: '临时分类', enabled: false });
    expect(result.loreCollections).toEqual([]);
    expect(result.hiddenLoreCollectionIds).toEqual([]);
    expect(normalizeNovelMaps(result.loreMaps)).toMatchObject([
      { id: map.id, target: { kind: 'entry', id: result.loreEntries[1].id }, scale: 'region', pins: map.pins },
      { id: 'catchall-map', target: { kind: 'collection', id: 'atlas-custom' }, scale: 'atlas' },
    ]);
  });

  it('hides a builtin after moving its records and refuses moving the catchall', () => {
    const source = {
      loreEntries: [entry({ id: 'world-entry', type: 'world' })],
      loreCollections: [],
      hiddenLoreCollectionIds: [],
    };
    const result = prepareLoreCollectionRemoval(source, 'atlas-world', 'move');
    expect(result.loreEntries[0].collectionId).toBe('atlas-custom');
    expect(result.hiddenLoreCollectionIds).toEqual(['atlas-world']);
    expect(() => prepareLoreCollectionRemoval(source, 'atlas-custom', 'move')).toThrow('不能移动');
  });

  it('restores a hidden catchall when moving a custom category into it', () => {
    const source = {
      loreEntries: [entry({ id: 'custom-entry', collectionId: 'custom-a' })],
      loreCollections: [{ id: 'custom-a', name: '临时分类', description: '', defaultType: 'custom' as const }],
      hiddenLoreCollectionIds: ['atlas-custom'],
    };
    const result = prepareLoreCollectionRemoval(source, 'custom-a', 'move');
    expect(result.hiddenLoreCollectionIds).toEqual([]);
    expect(result.loreEntries[0].collectionId).toBe('atlas-custom');
  });

  it('deletes the catchall and its archives without removing other categories', () => {
    const survivor = entry({ id: 'keep', type: 'location' });
    const source = { loreEntries: [entry({ id: 'drop', type: 'custom' }), survivor], loreCollections: [] };
    const patch = prepareLoreCollectionRemoval(source, 'atlas-custom');
    expect(patch.loreEntries).toEqual([survivor]);
    expect(patch.hiddenLoreCollectionIds).toEqual(['atlas-custom']);
    expect(getNovelLoreCollections(patch.loreCollections, patch.hiddenLoreCollectionIds).map((collection) => collection.id)).not.toContain('atlas-custom');
  });

  it('allows deleting every initial category and preserves the empty state on reload', () => {
    let source = {
      loreEntries: SYSTEM_NOVEL_LORE_COLLECTIONS.map((collection) => entry({ id: collection.id, type: collection.defaultType })),
      loreCollections: [], hiddenLoreCollectionIds: [],
    } as Parameters<typeof prepareLoreCollectionRemoval>[0];
    for (const collection of SYSTEM_NOVEL_LORE_COLLECTIONS) {
      source = prepareLoreCollectionRemoval(source, collection.id);
    }
    const reloaded = JSON.parse(JSON.stringify(source));
    expect(reloaded.loreEntries).toEqual([]);
    expect(getNovelLoreCollections(reloaded.loreCollections, reloaded.hiddenLoreCollectionIds)).toEqual([]);
    expect(resolveLoreCollectionId({ type: 'location' }, [])).toBeUndefined();
    const custom = { id: 'author', name: '作者分类', description: '', defaultType: 'custom' as const };
    expect(getNovelLoreCollections([custom], reloaded.hiddenLoreCollectionIds)).toEqual([custom]);
  });

  it('resolves orphaned collection ids through the visible fallback category', () => {
    const source = {
      loreEntries: [entry({ id: 'orphan', type: 'world', collectionId: 'deleted-custom' })],
      loreCollections: [],
      hiddenLoreCollectionIds: [],
    };
    const result = prepareLoreCollectionRemoval(source, 'atlas-world');
    expect(result.loreEntries).toEqual([]);
  });

  it('refuses removal of a builtin that is already hidden', () => {
    expect(() => prepareLoreCollectionRemoval({ loreEntries: [], loreCollections: [], hiddenLoreCollectionIds: ['atlas-world'] }, 'atlas-world')).toThrow('找不到');
  });

  it('deletes all maps owned by a removed category and only clears links on surviving maps', () => {
    const maps: NovelMapRecord[] = [
      { id: 'region-map', target: { kind: 'entry', id: 'region' }, scale: 'region', uri: 'region.png', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't' },
      { id: 'city-map', target: { kind: 'entry', id: 'city' }, scale: 'city', uri: 'city.png', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't', parentMapId: 'region-map' },
    ];
    const patch = prepareLoreCollectionRemoval({
      loreEntries: [entry({ id: 'region', type: 'location' }), entry({ id: 'city', type: 'world' })],
      loreMaps: maps,
    }, 'atlas-location');
    expect(patch.loreMaps).toEqual([{ ...maps[1], parentMapId: undefined }]);
    expect(patch.loreEntries.map((item) => item.id)).toEqual(['city']);
  });
});
