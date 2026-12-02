import { describe, expect, it, vi } from 'vitest';

import { buildChatSessionExportBundle, exportChatSessionBundle, importChatSessionBundle } from './chat-session-io';
import { copyNovelBackup } from './novel-backup-copy';
import { buildAtlasMapSourceHash } from '@/domain/novel-knowledge/atlas-maps';

const state = vi.hoisted(() => ({ json: '', pick: vi.fn(), persisted: [] as string[], persist: vi.fn<(input: { uri: string }) => Promise<string>>(async () => '') }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: state.pick }));
vi.mock('expo-sharing', () => ({ isAvailableAsync: vi.fn(async () => true), shareAsync: vi.fn() }));
vi.mock('expo-file-system/legacy', () => ({ EncodingType: { UTF8: 'utf8' }, cacheDirectory: 'cache://', documentDirectory: 'file:///app/', writeAsStringAsync: vi.fn(async (_uri: string, value: string) => { state.json = value; }), readAsStringAsync: vi.fn(async () => state.json) }));
vi.mock('expo-image-picker', () => ({}));
vi.mock('@/utils/novel-images', () => ({
  toStoredNovelImageRef: (uri: string) => uri,
  readNovelImageAsInlineData: vi.fn(async (uri: string) => ({ mimeType: uri.endsWith('.svg') ? 'image/svg+xml' : 'image/png', base64: uri.endsWith('.svg') ? 'PHN2Zy8+' : 'AQID', dataUri: uri.endsWith('.svg') ? 'data:image/svg+xml;base64,PHN2Zy8+' : 'data:image/png;base64,AQID' })),
  persistGeneratedImage: state.persist,
}));

describe('portable map backup integration', () => {
  it('exports, imports, persists, and clones maps with parent/pins and scene metadata', async () => {
    state.persisted.length = 0;
    state.persist.mockImplementation(async ({ uri }: { uri: string }) => { state.persisted.push(uri); return `novel-images/restored-${state.persisted.length}.bin`; });
    const at = '2026-11-24T00:00:00.000Z';
    const bundle = buildChatSessionExportBundle({ kind: 'novel', sessionId: 'book', title: '地图', config: { contextLength: 8192, mainPrompt: '', prefix: '', suffix: '', worldbookEntries: [], backgroundEnabled: true, bubbleOpacity: 1, memory: '' }, messages: [], novel: {
      id: 'book', name: '地图', createdAt: at, updatedAt: at,
      loreEntries: [{ id: 'place', type: 'location', name: '港口', aliases: [], content: '港口', enabled: true, collectionId: 'atlas-location' }],
      loreMaps: [
        { id: 'world', target: { kind: 'collection', id: 'atlas-location' }, scale: 'atlas', uri: 'novel-images/world.png', prompt: '总图', sourceHash: 'h1', model: 'm', updatedAt: at, pins: [{ entryId: 'place', x: 0.25, y: 0.5 }] },
        { id: 'region-a', target: { kind: 'entry', id: 'place' }, scale: 'region', uri: 'novel-images/region.svg', prompt: 'atlas-parent:world', sourceHash: 'h2', parentMapId: 'world', model: 'm', updatedAt: at, scene: { kind: 'historical', bounds: { x: 0, y: 0, width: 1, height: 1 } } },
        { id: 'region-b', target: { kind: 'entry', id: 'place' }, scale: 'region', uri: 'blob:temporary', prompt: '草图', sourceHash: 'h3', parentMapId: 'world', model: 'm', updatedAt: at },
        { id: 'viewport', target: { kind: 'entry', id: 'place' }, scale: 'region', uri: 'atlas-parent:world', prompt: '局部', sourceHash: 'h4', parentMapId: 'world', model: 'm', updatedAt: at, scene: { kind: 'historical', bounds: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } } },
      ],
    } as never });
    await exportChatSessionBundle(bundle);
    expect(state.json).toContain('data:image/png;base64,AQID');
    expect(state.json).toContain('data:image/svg+xml;base64,PHN2Zy8+');
    state.pick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'memory://backup', file: { text: async () => state.json }, size: new TextEncoder().encode(state.json).byteLength }] });
    const imported = await importChatSessionBundle();
    expect(state.persisted).toHaveLength(3);
    expect(imported.novel?.loreMaps?.[1].scene?.kind).toBe('historical');
    expect(imported.novel!.loreMaps![3].uri).toBe('atlas-parent:world');
    const cloned = copyNovelBackup(imported);
    expect(cloned.novel?.loreMaps?.[0].pins?.[0].entryId).toBe(cloned.novel?.loreEntries?.[0].id);
    expect(cloned.novel?.loreMaps?.[1].parentMapId).toBe(cloned.novel?.loreMaps?.[0].id);
    expect(cloned.novel?.loreMaps?.[3].uri).toBe(`atlas-parent:${cloned.novel?.loreMaps?.[0].id}`);
    for (const map of cloned.novel?.loreMaps ?? []) {
      expect(map.sourceHash).toBe(buildAtlasMapSourceHash(cloned.novel!, map.target, map.scale, map.parentMapId));
    }
  });

  it('stops import when a map cannot be persisted', async () => {
    state.persisted.length = 0;
    state.persist.mockRejectedValueOnce(new Error('disk full'));
    state.json = JSON.stringify({ version: 5, kind: 'novel', sessionId: 'fail', exportedAt: '2026-11-24T00:00:00.000Z', title: '失败', config: { contextLength: 8192, mainPrompt: '', prefix: '', suffix: '', worldbookEntries: [], backgroundEnabled: true, bubbleOpacity: 1, memory: '' }, messages: [], novel: { id: 'fail', name: '失败', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z', loreMaps: [{ id: 'map', target: { kind: 'collection', id: 'atlas-location' }, scale: 'atlas', uri: 'data:image/png;base64,AQID', prompt: '图', sourceHash: 'h', model: 'm', updatedAt: '2026-11-24T00:00:00.000Z' }] } });
    state.pick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'memory://backup', file: { text: async () => state.json } }] });
    await expect(importChatSessionBundle()).rejects.toThrow('内联图片无法落盘');
  });
});
