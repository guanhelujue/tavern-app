import { describe, expect, it, vi } from 'vitest';
import { CHAT_IMPORT_LIMITS } from './chat-session-schema';
import { importChatSessionBundle, prepareNovelMapsForExport, serializeChatSessionBundleForExport } from './chat-session-io';

const { getDocumentAsync } = vi.hoisted(() => ({ getDocumentAsync: vi.fn() }));

vi.mock('expo-document-picker', () => ({ getDocumentAsync }));
vi.mock('expo-file-system/legacy', () => ({}));
vi.mock('expo', () => ({}));
vi.mock('expo-image-picker', () => ({}));
vi.mock('@/utils/novel-images', () => ({
  toStoredNovelImageRef: (uri: string) => uri,
  readNovelImageAsInlineData: vi.fn(async () => ({ mimeType: 'image/svg+xml', base64: 'PHN2Zy8+', dataUri: 'data:image/svg+xml;base64,PHN2Zy8+' })),
  persistGeneratedImage: vi.fn(async () => 'novel-images/restored.svg'),
}));
vi.mock('expo-sharing', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));


function baseBundle() {
  return {
    version: 5 as const,
    kind: 'novel' as const,
    sessionId: 'novel-1',
    exportedAt: '2026-09-20T00:00:00.000Z',
    title: '测试小说',
    config: { contextLength: 8192, mainPrompt: '', prefix: '', suffix: '', worldbookEntries: [], backgroundEnabled: true, bubbleOpacity: 1, memory: '' },
    messages: [],
  };
}

describe('chat session export serialization', () => {
  it('materializes local map files before export instead of returning dead relative paths', async () => {
    const bundle = { ...baseBundle(), novel: {
      id: 'novel-local-map', name: '本地地图', createdAt: baseBundle().exportedAt, updatedAt: baseBundle().exportedAt,
      loreMaps: [{ id: 'map-local', target: { kind: 'collection', id: 'atlas-location' }, scale: 'atlas', uri: 'novel-images/map.svg', prompt: '地图', sourceHash: 'hash', model: 'local', updatedAt: baseBundle().exportedAt }],
    } } as any;
    const prepared = await prepareNovelMapsForExport(bundle);
    expect(prepared).not.toBe(bundle);
    expect(prepared.novel?.loreMaps?.[0]?.uri).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('returns JSON that can be parsed back', () => {
    const serialized = serializeChatSessionBundleForExport(baseBundle());
    expect(JSON.parse(serialized)).toMatchObject({ sessionId: 'novel-1', version: 5 });
  });

  it('round-trips array-form worldbook keys through export and import', async () => {
    const bundle = {
      ...baseBundle(),
      config: {
        ...baseBundle().config,
        worldbookEntries: [{
          id: 'entry-array-keys', keys: ['雾港', '老港'], content: '港口设定', enabled: true,
          createdAt: baseBundle().exportedAt, updatedAt: baseBundle().exportedAt,
        }],
      },
    };
    const serialized = serializeChatSessionBundleForExport(bundle);
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'memory://array-keys.json', file: { text: async () => serialized }, size: new TextEncoder().encode(serialized).byteLength }],
    });

    const imported = await importChatSessionBundle();
    expect(imported.config.worldbookEntries[0]?.keys).toEqual(['雾港', '老港']);
  });

  it('rejects a complete backup whose UTF-8 output exceeds the import limit', () => {
    const bundle = { ...baseBundle(), novel: {
      id: 'novel-1', name: '测试小说', createdAt: baseBundle().exportedAt, updatedAt: baseBundle().exportedAt,
      oversizedUnknownField: 'x'.repeat(CHAT_IMPORT_LIMITS.maxBytes),
    } } as any;
    expect(() => serializeChatSessionBundleForExport(bundle)).toThrow('超过大小限制');
  });

  it('round-trips a map-bearing novel above the former 12 MiB limit', async () => {
    const image = 'data:image/png;base64,' + 'A'.repeat(13 * 1024 * 1024);
    const bundle = { ...baseBundle(), novel: {
      id: 'novel-1', name: '地图测试书', createdAt: baseBundle().exportedAt, updatedAt: baseBundle().exportedAt,
      loreMaps: [{ id: 'map-1', target: { kind: 'collection', id: 'atlas-location' }, scale: 'atlas', uri: image,
        prompt: '雾港总图', sourceHash: 'source-1', model: 'qwen-image-2.1', updatedAt: baseBundle().exportedAt }],
    } } as any;
    const serialized = serializeChatSessionBundleForExport(bundle);
    const size = new TextEncoder().encode(serialized).byteLength;
    expect(size).toBeGreaterThan(12 * 1024 * 1024);
    expect(size).toBeLessThan(CHAT_IMPORT_LIMITS.maxBytes);
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'memory://backup.json', file: { text: async () => serialized }, size }],
    });
    const imported = await importChatSessionBundle();
    expect(imported.novel?.name).toBe('地图测试书');
    expect(imported.novel?.loreMaps?.[0].uri).toBe(image);
  });

  it('allows a marked high-resolution atlas within its dedicated 64 MiB backup budget', async () => {
    const image = 'data:image/png;base64,' + 'A'.repeat(34 * 1024 * 1024);
    const bundle = { ...baseBundle(), novel: {
      id: 'novel-4k', name: '4K地图测试书', createdAt: baseBundle().exportedAt, updatedAt: baseBundle().exportedAt,
      loreMaps: [{ id: 'map-4k', target: { kind: 'collection', id: 'atlas-location' }, scale: 'atlas', uri: image,
        prompt: '山河舆图', sourceHash: 'source-4k', model: 'qwen-image-2.1', updatedAt: baseBundle().exportedAt,
        width: 4096, height: 4096, pins: [{ entryId: 'location-a', x: 0.875, y: 0.125 }] }],
    } } as any;
    const serialized = serializeChatSessionBundleForExport(bundle);
    expect(new TextEncoder().encode(serialized).byteLength).toBeGreaterThan(CHAT_IMPORT_LIMITS.maxBytes);
    expect(JSON.parse(serialized).novel.loreMaps[0]).toMatchObject({ width: 4096, height: 4096, pins: [{ entryId: 'location-a' }] });
    const size = new TextEncoder().encode(serialized).byteLength;
    getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'memory://4k.json', file: { text: async () => serialized }, size }] });
    const imported = await importChatSessionBundle();
    expect(imported.novel?.loreMaps?.[0]).toMatchObject({ width: 4096, height: 4096, pins: [{ entryId: 'location-a', x: 0.875, y: 0.125 }] });
  });

  it('有 asset.size 时在读取文件正文前拒绝明显超限文件', async () => {
    const text = vi.fn(async () => { throw new Error('不应读取超限文件正文'); });
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'memory://oversized.json', size: 65 * 1024 * 1024, file: { text } }],
    });
    await expect(importChatSessionBundle()).rejects.toThrow('超过大小限制');
    expect(text).not.toHaveBeenCalled();
  });

  it('缺少 asset.size 时仍按实际 UTF-8 正文拒绝超限文件', async () => {
    const oversized = JSON.stringify({ ...baseBundle(), novel: {
      id: 'novel-1', name: '超限书', createdAt: baseBundle().exportedAt, updatedAt: baseBundle().exportedAt,
      worldName: '潮'.repeat(11 * 1024 * 1024),
    } });
    expect(oversized.length).toBeLessThan(CHAT_IMPORT_LIMITS.maxBytes);
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'memory://oversized-no-size.json', file: { text: async () => oversized } }],
    });
    await expect(importChatSessionBundle()).rejects.toThrow('超过大小限制');
  });
});
