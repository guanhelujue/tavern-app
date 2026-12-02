import type { SQLiteDatabase } from 'expo-sqlite';
import { serializeChapterMetadata, serializeNovelMetadata } from './novel-metadata';
import { NOVEL_STATE_COLLECTIONS } from './repositories/novel-state-documents';
import { migrateRetiredWorldSessions } from '@/domain/persistence/novel-persistence';

type Value = string | number | null;
type RecordValue = Record<string, unknown>;
export type LegacyEntity = { table: string; key: Record<string, Value>; row: Record<string, Value> };
export type LegacyPlan = { novels: RecordValue[]; entities: LegacyEntity[] };
export const record = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const array = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const number = (value: unknown, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const json = (value: unknown) => JSON.stringify(value);
export function parseLegacySnapshot(raw: string): RecordValue {
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('旧作品快照必须为对象。');
  const value = record(parsed);
  if ('state' in value && (!value.state || typeof value.state !== 'object' || Array.isArray(value.state))) {
    throw new Error('旧作品快照的 state 必须为对象。');
  }
  return record(value.state ?? value);
}

/** Pure source manifest, built before any database inspection. SQL names originate only here. */
export function buildLegacyPlan(raw: string, now: string): LegacyPlan {
  let source = parseLegacySnapshot(raw);
  if (source.novels !== undefined && !Array.isArray(source.novels)) throw new Error('旧作品列表必须为数组。');
  if (source.novelSessionLayout !== 'workbench' && Array.isArray(source.novels)) {
    source = migrateRetiredWorldSessions(source as never, true) as unknown as RecordValue;
  }
  const novels = array(source.novels);
  const entities: LegacyEntity[] = [];
  const add = (table: string, row: Record<string, Value>, keys: string[] = ['id']) => {
    entities.push({ table, row, key: Object.fromEntries(keys.map((key) => [key, row[key]])) });
  };
  const addMessages = (novelId: string, worldId: string, values: unknown) => {
    for (const [index, message] of array(values).entries()) add('messages', {
      id: text(message.id, `${novelId}-${worldId}-message-${index + 1}`), novel_id: novelId, world_id: worldId,
      role: text(message.role, 'user'), content: text(message.content), reasoning_content: text(message.reasoningContent), status: text(message.status, 'complete'),
      created_at: text(message.createdAt, now), updated_at: text(message.updatedAt, now), prompt_tokens: number(message.promptTokens), completion_tokens: number(message.completionTokens), model_id: text(message.modelId), sequence_no: index,
    });
  };
  const addMeta = (novelId: string, worldId: string, value: unknown) => {
    const meta = record(value);
    if (!Object.keys(meta).length) return;
    const { activeRequestId: _request, requestStatus: _status, agentStage: _stage, ...durable } = meta;
    add('novel_conversation_state', { novel_id: novelId, world_id: worldId, metadata_json: json(durable), updated_at: text(meta.updatedAt, now), state_revision: 1 }, ['novel_id', 'world_id']);
    for (const [kind, sourceValue] of [['memory', meta.memory], ['long_term', meta.longTermMemory], ['mid_term', meta.midTermMemories], ['short_term', meta.shortTermMemories]] as const) {
      const values = Array.isArray(sourceValue) ? sourceValue : [sourceValue];
      for (const [index, item] of values.entries()) {
        const content = typeof item === 'string' ? item : text(record(item).content ?? record(item).text);
        if (!content.trim()) continue;
        const tag = record(item)._index ?? index;
        const type = kind === 'short_term' || kind === 'mid_term' ? `${kind}_${String(tag)}` : kind;
        add('memories', { id: `conversation-memory:${json([novelId, worldId, type])}`, novel_id: novelId, world_id: worldId, memory_type: type, content,
          source_message_id: null, source_chapter_id: null, source_type: 'legacy', source_id: null, state_version: 0, confidence: 1, stale: 0, created_at: now, updated_at: now,
        }, ['novel_id', 'world_id', 'memory_type']);
      }
    }
  };
  const addSlotBook = (novelId: string, worldId: string, value: unknown) => {
    const book = record(value);
    if (!Array.isArray(book.slots)) return;
    const slots = array(book.slots);
    const previous = record(book.previousSnapshot);
    const metadata = { ...book, slots: slots.map((slot) => ({ ...slot, messages: [] })), previousSnapshot: book.previousSnapshot ? { ...previous, messages: [] } : null };
    add('novel_slot_books', { novel_id: novelId, world_id: worldId, metadata_json: json(metadata) }, ['novel_id', 'world_id']);
    const snapshots = slots.map((slot) => ({ key: `slot:${text(slot.id)}`, messages: array(slot.messages) }));
    if (book.previousSnapshot) snapshots.push({ key: 'previous', messages: array(previous.messages) });
    for (const snapshot of snapshots) {
      add('novel_slot_snapshot_counts', { novel_id: novelId, world_id: worldId, snapshot_key: snapshot.key, message_count: snapshot.messages.length }, ['novel_id', 'world_id', 'snapshot_key']);
      for (const [position, message] of snapshot.messages.entries()) add('novel_slot_messages', { novel_id: novelId, world_id: worldId, snapshot_key: snapshot.key, position, message_json: json(message) }, ['novel_id', 'world_id', 'snapshot_key', 'position']);
    }
  };
  for (const novel of novels) {
    const id = text(novel.id);
    if (!id) throw new Error('旧作品缺少 id，迁移已停止。');
    for (const [index, chapter] of array(novel.chapters).entries()) add('chapters', {
      id: text(chapter.id, `${id}-chapter-${index + 1}`), novel_id: id, chapter_index: number(chapter.index ?? chapter.chapterIndex, index + 1), title: text(chapter.title), content: text(chapter.content), status: text(chapter.status, 'draft'), created_at: text(chapter.createdAt, now), updated_at: text(chapter.updatedAt, now), json_extra: serializeChapterMetadata(chapter),
    });
    for (const [field, [table, idField]] of Object.entries(NOVEL_STATE_COLLECTIONS)) for (const [index, item] of array(novel[field]).entries()) add(table, {
      id: text(item[idField] ?? item.id, `${id}:${field}:${index}`), novel_id: id, state_version: number(item.stateVersion), created_at: text(item.createdAt ?? item.startedAt, now), updated_at: text(item.updatedAt ?? item.createdAt, now), content_json: json(item), ...(field === 'novelGenerationJobs' ? { status: text(item.status) } : {}),
    });
    for (const [field, table] of [['loreEntries', 'novel_lore_entries'], ['loreMaps', 'novel_lore_maps']] as const) for (const [index, item] of array(novel[field]).entries()) {
      const itemId = text(item.id);
      if (!itemId) throw new Error(`作品 ${id} 的 ${field} 记录缺少 id。`);
      add(table, { id: itemId, novel_id: id, content_json: json(item), sort_order: index }, ['novel_id', 'id']);
    }
    const biographyCollections = { ...record(novel.characterBiographies) };
    for (const character of array(novel.cast)) if (character.biographies) biographyCollections[text(character.id)] = character.biographies;
    for (const [characterId, collection] of Object.entries(biographyCollections)) {
      const biographies = Array.isArray(collection) ? array(collection) : Object.values(record(collection)).map(record);
      for (const [index, item] of biographies.entries()) {
        if (!text(item.content).trim()) continue;
        add('character_biographies', { id: text(item.id, `${id}:${characterId}:biography:${index}`), novel_id: id, character_id: characterId, title: text(item.title, '未命名小传'), request: text(item.request), content: text(item.content), created_at: text(item.createdAt, now), updated_at: text(item.updatedAt, now), sort_order: index }, ['novel_id', 'character_id', 'id']);
      }
    }
    const facts = array(novel.novelStoryFacts);
    if (facts.length) add('novel_workspace_documents', {
      novel_id: id, kind: 'legacy-facts', scope_id: id, content_json: json(facts),
    }, ['novel_id', 'kind', 'scope_id']);
    addMessages(id, 'legacy', record(source.novelConversations)[id]);
    addMeta(id, 'legacy', record(source.novelConversationMeta)[id]);
    for (const [scope, value] of Object.entries(record(source.novelWorldSessions))) if (scope === id || scope.startsWith(id + '::')) {
      const worldId = scope === id ? 'legacy' : scope.slice(id.length + 2), session = record(value);
      addMessages(id, worldId, session.messages); addMeta(id, worldId, session.meta);
      add('novel_workspace_documents', { novel_id: id, kind: 'world', scope_id: scope, content_json: json(session) }, ['novel_id', 'kind', 'scope_id']);
    }
    for (const [scope, value] of Object.entries(record(source.novelSlotBooks))) if (scope === id || scope.startsWith(id + '::')) addSlotBook(id, scope === id ? 'legacy' : scope.slice(id.length + 2), value);
    const inspiration = record(source.novelInspirationChats)[id];
    if (inspiration !== undefined) add('novel_workspace_documents', { novel_id: id, kind: 'inspiration', scope_id: id, content_json: json(inspiration) }, ['novel_id', 'kind', 'scope_id']);
  }
  return { novels, entities };
}

export async function insertLegacyEntity(db: SQLiteDatabase, entity: LegacyEntity) {
  const keys = Object.keys(entity.key);
  const condition = keys.map((field) => `${field} = ?`).join(' AND ');
  const existing = await db.getFirstAsync<Record<string, Value>>(`SELECT * FROM ${entity.table} WHERE ${condition}`, ...Object.values(entity.key));
  if (existing) {
    for (const owner of ['novel_id', 'world_id', 'character_id']) if (owner in entity.row && entity.row[owner] !== existing[owner]) throw new Error(`旧数据归属冲突：${entity.table}/${json(entity.key)}`);
    if (entity.table === 'novel_slot_books') {
      const current = record(JSON.parse(String(existing.metadata_json)));
      const incoming = record(JSON.parse(String(entity.row.metadata_json)));
      const slots = array(current.slots);
      const missing = array(incoming.slots).filter((slot) => !slots.some((item) => item.id === slot.id));
      if (missing.length || (!current.previousSnapshot && incoming.previousSnapshot)) {
        await db.runAsync('UPDATE novel_slot_books SET metadata_json = ? WHERE novel_id = ? AND world_id = ?',
          json({ ...current, slots: [...slots, ...missing], previousSnapshot: current.previousSnapshot ?? incoming.previousSnapshot }), entity.key.novel_id, entity.key.world_id);
      }
    }
    return false;
  }
  const columns = Object.keys(entity.row);
  await db.runAsync(`INSERT INTO ${entity.table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`, ...Object.values(entity.row));
  return true;
}

export type LegacySnapshotKey = { novel_id: string; world_id: string; snapshot_key: string };
const snapshotId = (key: Record<string, Value>) => json([key.novel_id, key.world_id, key.snapshot_key]);

async function validateSnapshot(db: SQLiteDatabase, key: LegacySnapshotKey) {
  const count = await db.getFirstAsync<{ n: number }>(
    'SELECT message_count AS n FROM novel_slot_snapshot_counts WHERE novel_id=? AND world_id=? AND snapshot_key=?',
    key.novel_id, key.world_id, key.snapshot_key);
  const positions = await db.getAllAsync<{ position: number }>(
    'SELECT position FROM novel_slot_messages WHERE novel_id=? AND world_id=? AND snapshot_key=? ORDER BY position',
    key.novel_id, key.world_id, key.snapshot_key);
  if (!count || count.n !== positions.length || positions.some((row, index) => row.position !== index)) {
    throw new Error(`迁移验证失败：存档快照消息数或位置不完整 ${json(key)}`);
  }
}

/** Decide group ownership before inserting any source rows. */
export async function findPreservedSnapshots(db: SQLiteDatabase, entities: LegacyEntity[]) {
  const preserved: LegacySnapshotKey[] = [];
  for (const entity of entities.filter((item) => item.table === 'novel_slot_snapshot_counts')) {
    const key = entity.key as LegacySnapshotKey;
    const book = await db.getFirstAsync<{ json: string }>(
      'SELECT metadata_json AS json FROM novel_slot_books WHERE novel_id=? AND world_id=?', key.novel_id, key.world_id);
    if (!book) continue;
    const metadata = record(JSON.parse(book.json));
    const exists = key.snapshot_key === 'previous' ? !!metadata.previousSnapshot
      : array(metadata.slots).some((slot) => `slot:${text(slot.id)}` === key.snapshot_key);
    if (!exists) continue;
    await validateSnapshot(db, key);
    preserved.push(key);
  }
  return preserved;
}

export function isPreservedSnapshot(entity: LegacyEntity, preserved: LegacySnapshotKey[]) {
  return (entity.table === 'novel_slot_messages' || entity.table === 'novel_slot_snapshot_counts')
    && preserved.some((key) => snapshotId(key) === snapshotId(entity.key));
}

export async function validateLegacyEntities(db: SQLiteDatabase, manifest: LegacyEntity[], preserved: LegacySnapshotKey[] = []) {
  for (const entity of manifest) {
    // A complete newer SQL snapshot supersedes the source snapshot as a unit.
    // Its source keys remain in the report; validation checks the winner below.
    if (isPreservedSnapshot(entity, preserved)) continue;
    const keys = { ...entity.key };
    for (const owner of ['novel_id', 'world_id', 'character_id']) if (owner in entity.row) keys[owner] = entity.row[owner];
    const row = await db.getFirstAsync(`SELECT 1 FROM ${entity.table} WHERE ${Object.keys(keys).map((field) => `${field} = ?`).join(' AND ')}`, ...Object.values(keys));
    if (!row) throw new Error(`迁移验证失败：缺少 ${entity.table}/${json(keys)}`);
  }
  const books = await db.getAllAsync<{ novelId: string; worldId: string; json: string }>(
    'SELECT novel_id AS novelId, world_id AS worldId, metadata_json AS json FROM novel_slot_books');
  const expected = new Set<string>();
  for (const book of books) {
    const metadata = record(JSON.parse(book.json));
    const keys = array(metadata.slots).map((slot) => `slot:${text(slot.id)}`);
    if (metadata.previousSnapshot) keys.push('previous');
    for (const snapshot_key of keys) {
      const key = { novel_id: book.novelId, world_id: book.worldId, snapshot_key };
      expected.add(snapshotId(key));
      await validateSnapshot(db, key);
    }
  }
  const snapshots = await db.getAllAsync<LegacySnapshotKey>('SELECT novel_id,world_id,snapshot_key FROM novel_slot_snapshot_counts');
  for (const key of snapshots) if (!expected.has(snapshotId(key))) throw new Error(`迁移验证失败：存档快照缺少元数据 ${json(key)}`);
}

export function aggregateMetadata(value: RecordValue) {
  return JSON.parse(serializeNovelMetadata(value, { includeLore: false })) as RecordValue;
}
