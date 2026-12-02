export type NovelMapTarget = {
  kind: 'collection' | 'entry';
  id: string;
};

export type NovelMapScale = 'atlas' | 'region' | 'city';

/** A normalized coordinate on the single atlas image, associated with a lore entry. */
export type NovelMapPin = {
  entryId: string;
  x: number;
  y: number;
};

export type NovelMapGenerator = {
  version: 1;
  seed: string;
  terrain: 'estuary' | 'inland' | 'islands';
};
export type AtlasBounds = { x: number; y: number; width: number; height: number };
export type AtlasSceneKind = 'city' | 'historical' | 'cultivation' | 'stellar';
export type AtlasFrame = { bounds: AtlasBounds; worldKey?: string; autoRegions?: boolean };

export type NovelMapRecord = {
  id: string;
  target: NovelMapTarget;
  scale: NovelMapScale;
  uri: string;
  prompt: string;
  sourceHash: string;
  parentMapId?: string;
  model: string;
  updatedAt: string;
  width?: number;
  height?: number;
  /** Optional author-adjusted pins. Coordinates are normalized to 0..1. */
  pins?: NovelMapPin[];
  /** Metadata for deterministic, app-generated SVG maps. */
  generator?: NovelMapGenerator;
  /** Azgaar world coordinates. Only the world stores the compressed editable .map project. */
  azgaar?: AtlasFrame & { project?: string };
  scene?: AtlasFrame & { kind: AtlasSceneKind };
};

export function atlasFrame(map?: Pick<NovelMapRecord, 'scene' | 'azgaar'>) {
  return map?.scene ?? map?.azgaar;
}
