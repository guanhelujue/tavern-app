import type { SQLiteDatabase } from 'expo-sqlite';
import type { Novel, NovelLoreEntry } from '@/types/tavern';
import type { NovelMapRecord } from '@/types/novel-map';

const JSON_CHUNK_SIZE = 256 * 1024;

async function readJsonChunks<T extends { id: string }>(db: SQLiteDatabase, table: 'novel_lore_entries' | 'novel_lore_maps', novelId: string): Promise<T[]> {
  const rows = await db.getAllAsync<{ id: string; total: number }>(`SELECT id, length(content_json) AS total FROM ${table} WHERE novel_id = ? ORDER BY sort_order`, novelId);
  if (rows.length === 0) return [];
  const result: T[] = [];
  const statement = await db.prepareAsync(`SELECT substr(content_json, ?, ?) AS content FROM ${table} WHERE novel_id = ? AND id = ?`);
  try {
    for (const row of rows) {
      try {
        const chunks: string[] = [];
        for (let offset = 1; offset <= row.total; offset += JSON_CHUNK_SIZE) {
          const query = await statement.executeAsync<{ content: string }>(offset, JSON_CHUNK_SIZE, novelId, row.id);
          const part = await query.getFirstAsync();
          if (!part) throw new Error('记录已不存在');
          chunks.push(part.content);
        }
        const record = JSON.parse(chunks.join('')) as T;
        result.push({ ...record, id: row.id });
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`无法读取知识库记录 ${novelId}/${table}/${row.id}：${detail}`, { cause });
      }
    }
  } finally {
    await statement.finalizeAsync();
  }
  return result;
}

export async function replaceNovelLore(db: SQLiteDatabase, novel: Pick<Novel, 'id' | 'loreEntries' | 'loreMaps'>) {
  const existingEntries = await db.getAllAsync<{ id: string }>('SELECT id FROM novel_lore_entries WHERE novel_id = ?', novel.id);
  const nextEntryIds = new Set((novel.loreEntries ?? []).map((entry) => entry.id));
  for (const row of existingEntries) if (!nextEntryIds.has(row.id)) await db.runAsync('DELETE FROM novel_lore_entries WHERE novel_id = ? AND id = ?', novel.id, row.id);
  for (const [sortOrder, entry] of (novel.loreEntries ?? []).entries()) {
    const content = JSON.stringify(entry);
    await db.runAsync('INSERT INTO novel_lore_entries (id, novel_id, content_json, sort_order) VALUES (?, ?, ?, ?) ON CONFLICT(novel_id, id) DO UPDATE SET content_json = excluded.content_json, sort_order = excluded.sort_order WHERE novel_lore_entries.content_json != excluded.content_json OR novel_lore_entries.sort_order != excluded.sort_order', entry.id, novel.id, content, sortOrder);
  }
  const existingMaps = await db.getAllAsync<{ id: string }>('SELECT id FROM novel_lore_maps WHERE novel_id = ?', novel.id);
  const nextMapIds = new Set((novel.loreMaps ?? []).map((map) => map.id));
  for (const row of existingMaps) if (!nextMapIds.has(row.id)) await db.runAsync('DELETE FROM novel_lore_maps WHERE novel_id = ? AND id = ?', novel.id, row.id);
  for (const [sortOrder, map] of (novel.loreMaps ?? []).entries()) {
    const content = JSON.stringify(map);
    await db.runAsync('INSERT INTO novel_lore_maps (id, novel_id, content_json, sort_order) VALUES (?, ?, ?, ?) ON CONFLICT(novel_id, id) DO UPDATE SET content_json = excluded.content_json, sort_order = excluded.sort_order WHERE novel_lore_maps.content_json != excluded.content_json OR novel_lore_maps.sort_order != excluded.sort_order', map.id, novel.id, content, sortOrder);
  }
}

export async function insertMissingNovelLore(db: SQLiteDatabase, novel: Pick<Novel, 'id' | 'loreEntries' | 'loreMaps'>) {
  for (const [sortOrder, entry] of (novel.loreEntries ?? []).entries()) {
    const collision = await db.getFirstAsync<{ novelId: string }>('SELECT novel_id AS novelId FROM novel_lore_entries WHERE id = ?', entry.id);
    if (collision && collision.novelId !== novel.id) throw new Error(`Lore entry id ${entry.id} belongs to ${collision.novelId}, not ${novel.id}`);
    if (collision) continue;
    await db.runAsync('INSERT OR IGNORE INTO novel_lore_entries (id, novel_id, content_json, sort_order) VALUES (?, ?, ?, ?)', entry.id, novel.id, JSON.stringify(entry), sortOrder);
  }
  for (const [sortOrder, map] of (novel.loreMaps ?? []).entries()) {
    const collision = await db.getFirstAsync<{ novelId: string }>('SELECT novel_id AS novelId FROM novel_lore_maps WHERE id = ?', map.id);
    if (collision && collision.novelId !== novel.id) throw new Error(`Lore map id ${map.id} belongs to ${collision.novelId}, not ${novel.id}`);
    if (collision) continue;
    await db.runAsync('INSERT OR IGNORE INTO novel_lore_maps (id, novel_id, content_json, sort_order) VALUES (?, ?, ?, ?)', map.id, novel.id, JSON.stringify(map), sortOrder);
  }
}

export async function loadNovelLore(db: SQLiteDatabase, novelId: string) {
  const loreEntries = await readJsonChunks<NovelLoreEntry>(db, 'novel_lore_entries', novelId);
  const loreMaps = await readJsonChunks<NovelMapRecord>(db, 'novel_lore_maps', novelId);
  return { loreEntries, loreMaps };
}
