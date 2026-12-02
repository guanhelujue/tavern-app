import type { NovelMapGenerator, NovelMapRecord, NovelMapPin, NovelMapScale } from '@/types/novel-map';

const SCALES: readonly NovelMapScale[] = ['atlas', 'region', 'city'];

/** Width in CSS pixels that shows a source image without enlarging its physical pixels. */
export function getAtlasDisplayWidth(sourceWidth: number | undefined, availableWidth: number, pixelRatio = 1) {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(availableWidth) || sourceWidth! <= 0 || availableWidth <= 0) {
    return Math.max(0, availableWidth);
  }
  return Math.min(availableWidth, sourceWidth! / Math.max(1, pixelRatio));
}

/** Zoom where one source pixel maps to one physical display pixel. */
export function getAtlasOneToOneZoom(sourceWidth: number | undefined, viewportWidth: number, pixelRatio = 1) {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(viewportWidth) || sourceWidth! <= 0 || viewportWidth <= 0) return 1;
  return sourceWidth! / (viewportWidth * Math.max(1, pixelRatio));
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** SVG map data URIs are intentionally self-contained and can be downloaded on web. */
export function isSvgMapUri(uri: string | undefined | null) {
  if (/^(?:file:\/\/|novel-images\/)[^?#]+\.svg(?:[?#]|$)/i.test(uri ?? '')) return true;
  return /^data:image\/svg\+xml(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/]+=*$/i.test(uri?.trim() ?? '');
}

function generator(value: unknown): NovelMapGenerator | undefined {
  const raw = record(value);
  const version = raw?.version;
  const seed = text(raw?.seed)?.trim();
  const terrain = text(raw?.terrain);
  return version === 1 && seed && (terrain === 'estuary' || terrain === 'inland' || terrain === 'islands')
    ? { version: 1, seed, terrain }
    : undefined;
}

function azgaar(value: unknown): NovelMapRecord['azgaar'] {
  const raw = record(value), bounds = record(raw?.bounds);
  if (!bounds) return undefined;
  const { x, y, width, height } = bounds;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number'
    || ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0
    || x + width > 1.000001 || y + height > 1.000001) return undefined;
  return { bounds: { x, y, width, height }, ...(typeof raw?.worldKey === 'string' && raw.worldKey ? { worldKey: raw.worldKey } : {}),
    ...(raw?.autoRegions === true ? { autoRegions: true } : {}),
    ...(typeof raw?.project === 'string' && raw.project ? { project: raw.project } : {}) };
}

function pins(value: unknown): NovelMapPin[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.flatMap((item) => {
    const raw = record(item);
    const entryId = text(raw?.entryId)?.trim();
    const x = raw?.x;
    const y = raw?.y;
    return entryId && typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
      ? [{ entryId, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }]
      : [];
  });
  return result.length ? result : undefined;
}

export function normalizeNovelMaps(value: unknown): NovelMapRecord[] {
  if (!Array.isArray(value)) return [];
  const result: NovelMapRecord[] = [];
  for (const item of value) {
    const raw = record(item);
    const target = record(raw?.target);
    const id = text(raw?.id)?.trim();
    const targetKind = text(target?.kind);
    const targetId = text(target?.id)?.trim();
    const scale = text(raw?.scale);
    const uri = text(raw?.uri)?.trim();
    const prompt = text(raw?.prompt)?.trim();
    const sourceHash = text(raw?.sourceHash)?.trim();
    const model = text(raw?.model);
    const updatedAt = text(raw?.updatedAt);
    const validTargetScale = targetKind === 'collection'
      ? scale === 'atlas'
      : targetKind === 'entry' && (scale === 'region' || scale === 'city');
    if (!id || (targetKind !== 'collection' && targetKind !== 'entry') || !targetId
      || !scale || !SCALES.includes(scale as NovelMapScale) || !validTargetScale
      || !uri || !prompt || !sourceHash || model === undefined || !updatedAt) {
      continue;
    }
    const project = azgaar(raw?.azgaar);
    const sceneFrame = azgaar(raw?.scene);
    const kind = record(raw?.scene)?.kind;
    const recipe = generator(raw?.generator);
    const normalized: NovelMapRecord = {
      id,
      target: { kind: targetKind, id: targetId },
      scale: scale as NovelMapScale,
      uri,
      prompt,
      sourceHash,
      ...(text(raw?.parentMapId)?.trim() ? { parentMapId: text(raw?.parentMapId)!.trim() } : {}),
      model,
      updatedAt,
      ...(typeof raw?.width === 'number' && Number.isFinite(raw.width) && raw.width > 0 ? { width: raw.width } : {}),
      ...(typeof raw?.height === 'number' && Number.isFinite(raw.height) && raw.height > 0 ? { height: raw.height } : {}),
      ...(pins(raw?.pins) ? { pins: pins(raw?.pins) } : {}),
      ...(recipe && isSvgMapUri(uri) ? { generator: recipe } : {}),
      ...(project ? { azgaar: project } : {}),
      ...(sceneFrame && (kind === 'city' || kind === 'historical' || kind === 'cultivation' || kind === 'stellar')
        ? { scene: { bounds: sceneFrame.bounds, worldKey: sceneFrame.worldKey, autoRegions: sceneFrame.autoRegions, kind } } : {}),
    };
    const targetKey = `${normalized.target.kind}:${normalized.target.id}`;
    const duplicateIdIndex = result.findIndex((map) => map.id === normalized.id);
    if (duplicateIdIndex >= 0) result.splice(duplicateIdIndex, 1);
    const existingIndex = result.findIndex((map) => `${map.target.kind}:${map.target.id}` === targetKey);
    if (existingIndex >= 0) result[existingIndex] = normalized;
    else result.push(normalized);
  }
  const ids = new Set(result.map((map) => map.id));
  return result.map((map) => map.parentMapId && map.parentMapId !== map.id && ids.has(map.parentMapId)
    ? map
    : map.parentMapId
      ? { ...map, parentMapId: undefined }
      : map);
}

export function cleanNovelMapPins(pins: NovelMapPin[] | undefined, validEntryIds: Set<string>): NovelMapPin[] {
  const seen = new Set<string>();
  return (pins ?? []).filter((pin) => {
    if (!validEntryIds.has(pin.entryId) || seen.has(pin.entryId)) return false;
    seen.add(pin.entryId);
    return true;
  });
}

export function retainLoreMapEntries(maps: NovelMapRecord[], entryIds: Set<string>): NovelMapRecord[] {
  const retained = maps.filter(map => map.target.kind !== 'entry' || entryIds.has(map.target.id));
  const mapIds = new Set(retained.map(map => map.id));
  return retained.filter(map => !map.uri.startsWith('atlas-parent:') || mapIds.has(map.uri.slice('atlas-parent:'.length)))
    .map(map => {
      const pins = map.pins && cleanNovelMapPins(map.pins, entryIds);
      const missingParent = map.parentMapId && !mapIds.has(map.parentMapId);
      if (!missingParent && pins?.length === map.pins?.length) return map;
      return { ...map, pins, ...(missingParent ? { parentMapId: undefined } : {}) };
    });
}
