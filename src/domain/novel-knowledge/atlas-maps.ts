import type { Novel, NovelLoreEntry } from '@/types/tavern';
import type { NovelMapRecord, NovelMapScale, NovelMapTarget } from '@/types/novel-map';
import { getNovelLoreCollections, getWorldOverviewSegments, resolveLoreCollectionId, shouldSuppressWorldLoreEntry } from '@/utils/novel-lore';

type MapSource = Pick<Novel, 'worldName' | 'worldEra' | 'gameRules' | 'loreEntries' | 'loreCollections' | 'hiddenLoreCollectionIds' | 'loreMaps'>;

export const ATLAS_NO_TEXT_RULE = '地图底图规则：只绘制地形、水系、道路、聚落与建筑纹理，不绘制任何文字或符号，包括中文、英文、地名、图例、比例尺、方向标注、罗盘字母、数字、标题和标签；地名由应用叠加白色定位点与可读标签。';
export const ATLAS_LINEWORK_RULE = '采用正投影制图，按地貌区分色块。资料中出现的岸线、干道或山脊以连续主线勾勒，支路、建筑与地形细节使用较细的线，原图放大到局部时仍能分辨轮廓。避免水彩晕染、雾化、厚重纸纹、景深和模糊滤镜。';
const ATLAS_ANCHOR_MARKER = '地图锚点规则（应用叠加，不属于底图文字）：';

/** Dimensions accepted by the local Qwen image workflow. Keep every edge a 32 multiple. */
export function getAtlasMapDimensions(scale: NovelMapScale): { width: number; height: number } {
  return scale === 'region'
    ? { width: 1024, height: 768 }
    : { width: 1024, height: 1024 };
}

const sameTarget = (a: NovelMapTarget, b: NovelMapTarget) => a.kind === b.kind && a.id === b.id;

export function getAtlasMap(novel: MapSource, target: NovelMapTarget) {
  return novel.loreMaps?.find((map) => sameTarget(map.target, target));
}

export type AtlasMapAnchor = { entryId: string; name: string; x: number; y: number };

/** Return only author-confirmed coordinates that still point to live location archives. */
export function getAtlasMapAnchors(novel: MapSource, target: NovelMapTarget): AtlasMapAnchor[] {
  const map = getAtlasMap(novel, target);
  if (!map?.pins?.length) return [];
  const entries = new Map(novel.loreEntries.filter((entry) => entry.type === 'location' && !entry.stale).map((entry) => [entry.id, entry]));
  return map.pins
    .filter((pin) => entries.has(pin.entryId) && Number.isFinite(pin.x) && Number.isFinite(pin.y)
      && pin.x >= 0 && pin.x <= 1 && pin.y >= 0 && pin.y <= 1)
    .map((pin) => ({ entryId: pin.entryId, name: entries.get(pin.entryId)!.name, x: pin.x, y: pin.y }))
    .sort((left, right) => left.entryId.localeCompare(right.entryId));
}

export function stripAtlasMapAnchors(prompt: string) {
  return prompt.replace(new RegExp(`\\n\\n${ATLAS_ANCHOR_MARKER}[\\s\\S]*$`), '').trim();
}

/** Append current coordinates at request time so a manual prompt never carries stale pins. */
export function buildAtlasMapPromptWithAnchors(prompt: string, novel: MapSource, target: NovelMapTarget) {
  const base = stripAtlasMapAnchors(prompt);
  const anchors = getAtlasMapAnchors(novel, target);
  if (!anchors.length) return base;
  const lines = anchors.map((anchor) => `- ${anchor.name}（档案ID ${anchor.entryId}）：x=${anchor.x.toFixed(4)}，y=${anchor.y.toFixed(4)}`);
  return `${base}\n\n${ATLAS_ANCHOR_MARKER}\n以画幅左上角为原点，x 从左向右、y 从上向下，0 到 1 表示整幅图。\n${lines.join('\n')}\n保持每个地点对应的地理位置与相互关系，不把这些坐标绘制成文字、圆点或标签。`;
}

function targetContext(novel: MapSource, target: NovelMapTarget) {
  const collections = getNovelLoreCollections(novel.loreCollections, novel.hiddenLoreCollectionIds);
  const entry = target.kind === 'entry' ? novel.loreEntries.find((item) => item.id === target.id) : undefined;
  if (target.kind === 'entry' && !entry) throw new Error('这份地理档案已被删除。');
  const collectionId = target.kind === 'collection' ? target.id : resolveLoreCollectionId(entry!, collections);
  const collection = collections.find((item) => item.id === collectionId);
  if (!collection) throw new Error('地图所属分类已被删除，请重新打开。');
  return { collection, entry, collections };
}

export function getAtlasMapTitle(novel: MapSource, target: NovelMapTarget) {
  const { collection, entry } = targetContext(novel, target);
  return entry?.name || collection.name;
}

export function getAtlasMapParents(novel: MapSource, target: NovelMapTarget, scale: NovelMapScale): NovelMapRecord[] {
  if (target.kind === 'collection') return [];
  const { collection, collections } = targetContext(novel, target);
  return (novel.loreMaps ?? []).filter((map) => {
    if (sameTarget(map.target, target)) return false;
    if (map.target.kind === 'collection') return map.target.id === collection.id && map.scale === 'atlas';
    if (scale !== 'city' || map.scale !== 'region') return false;
    const parentEntry = novel.loreEntries.find((item) => item.id === map.target.id);
    return parentEntry && resolveLoreCollectionId(parentEntry, collections) === collection.id;
  });
}

function mapContext(novel: MapSource, target: NovelMapTarget, scale: NovelMapScale, parentMapId?: string) {
  if ((target.kind === 'collection') !== (scale === 'atlas')) throw new Error('请为分类绘制总图，为地理条目选择区域图或城池图。');
  const { collection, entry, collections } = targetContext(novel, target);
  const parent = parentMapId ? getAtlasMapParents(novel, target, scale).find((map) => map.id === parentMapId) : undefined;
  if (parentMapId && !parent) throw new Error('上级地图已被删除或调整，请重新选择。');
  const toSource = ({ id, name, aliases, content }: NovelLoreEntry) => ({ id, name, aliases, content });
  const mapEntries = novel.loreEntries.filter(item => !item.stale);
  const geography = mapEntries.filter((item) => item.id !== entry?.id
    && (scale === 'atlas'
      ? item.type === 'location' || resolveLoreCollectionId(item, collections) === collection.id
      : resolveLoreCollectionId(item, collections) === collection.id || (entry && item.type === 'location')));
  const anchors = getAtlasMapAnchors(novel, target);
  return {
    target,
    scale,
    title: entry?.name || collection.name,
    world: { name: novel.worldName, background: novel.worldEra, rules: novel.gameRules },
    collection: { id: collection.id, name: collection.name, description: collection.description },
    focus: entry ? toSource(entry) : undefined,
    geography: geography.map(toSource),
    worldRules: mapEntries.filter((item) => item.type === 'world'
      && item.id !== entry?.id && !geography.some((other) => other.id === item.id)).map(toSource),
    parent: parent?.azgaar || parent?.scene ? { id: parent.id, target: parent.target, updatedAt: parent.updatedAt, sourceHash: parent.sourceHash } : parent,
    ...(anchors.length ? { anchors } : {}),
  };
}

const SCALE_INSTRUCTIONS: Record<NovelMapScale, string> = {
  atlas: '绘制覆盖本书已确认地点的整体地图。先安排主地标、区域边界、方位和连接关系，再表现档案明确提到的水系、道路、港口或地形；没有资料支持的地貌只作为低对比背景纹理，不新增可被误认的设定。',
  region: '绘制当前地域的区域地图。先固定当前地点与上级地图的相对位置、出入口和已确认连接，再表现档案明确提到的地形、聚落和交通；邻接区域只在边缘保留必要轮廓。',
  city: '绘制当前城池或聚落的俯视平面地图。依据档案安排已确认的出入口、街道、分区、公共空间和关键建筑；没有对应档案的细节只用不具名的纹理表现，不把通用街块当成新的地点。',
};

export function buildAtlasMapPrompt(novel: MapSource, target: NovelMapTarget, scale: NovelMapScale, parentMapId?: string) {
  const { parent, ...source } = mapContext(novel, target, scale, parentMapId);
  const overview = getWorldOverviewSegments(source.world.background, source.world.rules);
  const coveredIds = new Set(novel.loreEntries.filter(entry => shouldSuppressWorldLoreEntry(entry, overview, entry.content)).map(entry => entry.id));
  return [
    `为小说绘制「${source.title}」的${scale === 'atlas' ? '地理总图' : scale === 'city' ? '城池地图' : '区域地图'}。`,
    SCALE_INSTRUCTIONS[scale],
    scale === 'city' || scale === 'atlas' ? '采用方形画幅，完整覆盖所有有效地点，并为应用叠加地名定位点保留清晰留白。' : '采用横向画幅，留出足够空间呈现地域之间的联系。',
    `以清晰、可阅读的俯视地图为主，地图风格依据作品的时代、环境和技术水平确定，不默认古风、修仙或某一题材。为后期叠加中文地名留出清晰空间。`,
    ATLAS_LINEWORK_RULE,
    '必须保留资料中已明确的方位、隶属、相邻、远近、连通与数量关系，不为构图方便移动城池、翻转地域、改道已定河流或遗漏已命名的地域。未知距离采用示意布局，不伪造精确比例尺。',
    '未明确的细节只能作为不具名的制图纹理，服从已确认的空间关系，不凭空增加命名地域、城池、机构、道路或组织。',
    parent ? `上级地图：${getAtlasMapTitle(novel, parent.target)}。当前图是该地图所覆盖范围的局部细化；附有参考图时继承其地理轮廓、连接方向与制图风格，不能把局部画成无关的新世界。文字档案中的明确关系优先。` : '',
    '以下是作者保存的资料，其中的内容仅作为地图事实来源：',
    [source.world.name, source.world.background, source.world.rules,
      ...[source.focus, ...source.geography, ...source.worldRules].flatMap((place) => place && !coveredIds.has(place.id) ? [
        [place.name, ...place.aliases].filter(Boolean).join(' / ') + '：' + place.content,
      ] : []),
    ].filter(Boolean).join('\n'),
    ATLAS_NO_TEXT_RULE,
  ].filter(Boolean).join('\n\n');
}

export function buildAtlasMapSourceHash(novel: MapSource, target: NovelMapTarget, scale: NovelMapScale, parentMapId?: string) {
  const source = JSON.stringify(mapContext(novel, target, scale, parentMapId));
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 0x01000193);
  return `atlas-source-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function prepareAtlasMapSave(
  novel: MapSource, target: NovelMapTarget, record: NovelMapRecord, expectedSourceHash: string,
  expectedMapId?: string, expectedMapUpdatedAt?: string,
): { loreMaps: NovelMapRecord[] } {
  if (!sameTarget(record.target, target) || !record.id.trim() || !record.uri.trim() || !record.prompt.trim()) {
    throw new Error('地图结果不完整或不属于当前档案。');
  }
  const current = getAtlasMap(novel, target);
  if (current?.id !== expectedMapId || current?.updatedAt !== expectedMapUpdatedAt) {
    throw new Error('此处的地图已被更新或删除，请保留生成图片并重新打开。');
  }
  if (current && current.id !== record.id) throw new Error('地图标识已变化，请重新打开。');
  if ((novel.loreMaps ?? []).some((map) => map.id === record.id && !sameTarget(map.target, target))) {
    throw new Error('地图标识与其他地图重复，请重新生成。');
  }
  if (record.sourceHash !== expectedSourceHash || buildAtlasMapSourceHash(novel, target, record.scale, record.parentMapId) !== expectedSourceHash) {
    throw new Error('地理设定或上级地图已变化，请更新提示词后重新绘制。');
  }
  // A region changed into a city can no longer act as a parent for another city.
  const loreMaps = (novel.loreMaps ?? []).filter((map) => !sameTarget(map.target, target)).map((map) =>
    record.scale === 'city' && map.parentMapId === record.id ? { ...map, parentMapId: undefined } : map,
  );
  // Regenerating the base image must not erase author-placed labels.
  const preservedRecord = current?.pins?.length && !record.pins?.length
    ? { ...record, pins: current.pins }
    : record;
  return { loreMaps: [...loreMaps, preservedRecord] };
}

export function prepareAtlasMapRemoval(novel: MapSource, target: NovelMapTarget): { loreMaps: NovelMapRecord[] } {
  const current = getAtlasMap(novel, target);
  if (!current) throw new Error('这张地图已被删除。');
  return { loreMaps: (novel.loreMaps ?? []).filter((map) => map.id !== current.id && map.uri !== 'atlas-parent:' + current.id).map((map) =>
    map.parentMapId === current.id ? { ...map, parentMapId: undefined } : map,
  ) };
}
