/** Lore / settings knowledge types (non-character). */

export const NOVEL_LORE_TYPES = [
  'world',
  'location',
  'faction',
  'item',
  'lore',
  'custom',
] as const;

export type NovelLoreTypeId = (typeof NOVEL_LORE_TYPES)[number];

export type NovelLoreCollection = {
  id: string;
  name: string;
  description: string;
  defaultType: NovelLoreTypeId;
};

export const NOVEL_LORE_TYPE_LABELS: Record<NovelLoreTypeId, string> = {
  world: '运行机制',
  location: '地点',
  faction: '势力',
  item: '物品',
  lore: '设定',
  custom: '其他',
};

export const WORLD_MECHANICS_COLLECTION_ID = 'atlas-world';

/**
 * One set of built-in categories, with optional author-created categories.
 * defaultType is internal routing metadata, not a second classification to manage.
 */
export const SYSTEM_NOVEL_LORE_COLLECTIONS: readonly NovelLoreCollection[] = [
  { id: WORLD_MECHANICS_COLLECTION_ID, name: NOVEL_LORE_TYPE_LABELS.world, description: '记录全局制度、能力与技术的生效条件、代价和例外。', defaultType: 'world' },
  { id: 'atlas-location', name: '山河舆图', description: '地点、区域、城池、山川、建筑与空间关系', defaultType: 'location' },
  { id: 'atlas-faction', name: '势力谱系', description: '组织、阵营、门派与权力结构', defaultType: 'faction' },
  { id: 'atlas-item', name: '器物典藏', description: '兵器、道具、遗物与关键资源', defaultType: 'item' },
  { id: 'atlas-lore', name: '规则与传闻', description: '具体事件、历史、风俗、传闻与局部知识', defaultType: 'lore' },
  { id: 'atlas-custom', name: '未分类', description: '尚未归入分类的设定', defaultType: 'custom' },
] as const;

export function getSystemLoreCollectionId(type: NovelLoreTypeId): string {
  return SYSTEM_NOVEL_LORE_COLLECTIONS.find((collection) => collection.defaultType === type)?.id
    ?? 'atlas-custom';
}

/** Maximum number of locations extracted from background in one review. */
export const MAX_NOVEL_LOCATION_EXTRACTION_TOTAL = 20;

/** Maximum length of an AI-generated lore summary used in prompts. */
export const MAX_NOVEL_LORE_SUMMARY_LENGTH = 600;

/** Legacy short records served as both archive and prompt summary before the split. */
export const LEGACY_NOVEL_LORE_SUMMARY_LENGTH = 200;

export function isNovelLoreTypeId(value: unknown): value is NovelLoreTypeId {
  return typeof value === 'string' && (NOVEL_LORE_TYPES as readonly string[]).includes(value);
}
