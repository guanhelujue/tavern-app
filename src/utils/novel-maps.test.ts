import { describe, expect, it } from 'vitest';

import { cleanNovelMapPins, isSvgMapUri, normalizeNovelMaps } from './novel-maps';

describe('normalizeNovelMaps', () => {
  it('round-trips valid generated SVG metadata and rejects malformed generator metadata', () => {
    const generator = { version: 1, seed: '雾港-42', terrain: 'estuary' };
    const [map] = normalizeNovelMaps([{ id: 'svg', target: { kind: 'collection', id: 'c' }, scale: 'atlas', uri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', prompt: 'p', sourceHash: 'h', model: 'offline-svg', updatedAt: 't', generator }]);
    expect(map.generator).toEqual(generator);
    expect(normalizeNovelMaps([{ id: 'bad-svg-meta', target: { kind: 'collection', id: 'c' }, scale: 'atlas', uri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't', generator: { version: 2, seed: '', terrain: 'space' } }])[0].generator).toBeUndefined();
  });

  it('recognizes inline SVGs and their native stored files as vector maps', () => {
    expect(isSvgMapUri('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(true);
    expect(isSvgMapUri('novel-images/generated-map.svg')).toBe(true);
    expect(isSvgMapUri('data:image/png;base64,AAAA')).toBe(false);
    expect(isSvgMapUri('https://example.test/map.svg')).toBe(false);
  });


  it('validates map records and keeps the later record for duplicate targets', () => {
    const result = normalizeNovelMaps([
      {
        id: 'map-1', target: { kind: 'entry', id: 'entry-1' }, scale: 'city',
        uri: 'asset://map-1', prompt: '保留城池关系', sourceHash: 'hash', model: 'local',
        updatedAt: '2026-11-19', width: 1200, height: 800,
      },
      {
        id: 'map-2', target: { kind: 'entry', id: 'entry-1' }, scale: 'city',
        uri: 'asset://map-2', prompt: '新图', sourceHash: 'hash-2', model: 'local', updatedAt: '2026-11-20',
      },
      {
        id: 'map-3', target: { kind: 'entry', id: 'entry-2' }, scale: 'region',
        uri: 'asset://map-3', prompt: '保留数据', sourceHash: 'hash-3', model: 'local', updatedAt: '2026-11-20',
      },
      {
        id: 'map-3', target: { kind: 'entry', id: 'entry-3' }, scale: 'city',
        uri: 'asset://map-3-new-target', prompt: '新目标', sourceHash: 'hash-4', model: 'local', updatedAt: '2026-11-21',
      },
      { id: 'bad', target: { kind: 'wrong', id: 'x' }, scale: 'city' },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ id: 'map-2', uri: 'asset://map-2' });
    expect(result[1]).toMatchObject({ id: 'map-3', target: { id: 'entry-3' }, uri: 'asset://map-3-new-target' });
  });

  it('rejects empty fields, mismatched targets, and clears invalid parent references', () => {
    const result = normalizeNovelMaps([
      { id: 'parent', target: { kind: 'collection', id: 'c' }, scale: 'atlas', uri: 'atlas', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't' },
      { id: 'child', target: { kind: 'entry', id: 'e' }, scale: 'region', uri: 'region', prompt: 'p', sourceHash: 'h', parentMapId: 'parent', model: 'm', updatedAt: 't' },
      { id: 'self', target: { kind: 'entry', id: 's' }, scale: 'city', uri: 'city', prompt: 'p', sourceHash: 'h', parentMapId: 'self', model: 'm', updatedAt: 't' },
      { id: 'bad-kind', target: { kind: 'collection', id: 'x' }, scale: 'region', uri: 'x', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't' },
      { id: 'bad-field', target: { kind: 'entry', id: 'x' }, scale: 'city', uri: '', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't' },
    ]);
    expect(result).toHaveLength(3);
    expect(result.find((map) => map.id === 'child')?.parentMapId).toBe('parent');
    expect(result.find((map) => map.id === 'self')?.parentMapId).toBeUndefined();
  });

  it('keeps normalized atlas pins and clamps coordinates for legacy records', () => {
    const [map] = normalizeNovelMaps([{ id: 'atlas', target: { kind: 'collection', id: 'c' }, scale: 'atlas', uri: 'asset://map', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 't', pins: [
      { entryId: 'north', x: -0.2, y: 1.4 }, { entryId: '', x: 0.5, y: 0.5 }, { entryId: 'bad', x: '0.5', y: 0.5 },
    ] }]);
    expect(map.pins).toEqual([{ entryId: 'north', x: 0, y: 1 }]);
  });

  it('cleans duplicate and stale pins when the latest lore set changes', () => {
    expect(cleanNovelMapPins([
      { entryId: 'valid', x: 0.1, y: 0.2 },
      { entryId: 'valid', x: 0.8, y: 0.9 },
      { entryId: 'deleted', x: 0.5, y: 0.5 },
    ], new Set(['valid']))).toEqual([{ entryId: 'valid', x: 0.1, y: 0.2 }]);
  });
});
