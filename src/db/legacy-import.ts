import AsyncStorage from '@react-native-async-storage/async-storage';
import SQLiteStorage from 'expo-sqlite/kv-store';
import { EncodingType, documentDirectory, writeAsStringAsync } from 'expo-file-system/legacy';
import type { SQLiteDatabase } from 'expo-sqlite';
import { runDatabaseWrite } from './transaction';
import { getNovel, listNovels, upsertNovel } from './repositories/novels';
import { aggregateMetadata, buildLegacyPlan, findPreservedSnapshots, isPreservedSnapshot, insertLegacyEntity, type LegacySnapshotKey, parseLegacySnapshot, record, type LegacyEntity } from './legacy-migration-plan';

export const LEGACY_STORE_KEY = 'tavern-mobile-store-v1';
const LEGACY_BACKUP_FILE = 'tavern-store-v1-legacy-backup.json';
type LegacyStorage = { getItem: (key: string) => Promise<string | null> };
export type LegacyImportReport = {
  backupUri?: string; backupUris?: string[];
  novels: number; messages: number; chapters: number; memories: number;
  fingerprint: string;
  manifest: LegacyEntity[];
  sourceCounts: Record<string, number>;
  insertedCounts: Record<string, number>;
  preservedSnapshots: LegacySnapshotKey[];
};
function fingerprint(parts: string[]) {
  let hash = 2166136261;
  for (const part of parts.sort()) {
    for (let index = 0; index < part.length; index += 1) {
      hash ^= part.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16);
}

/** Writes a recoverable copy before any database import is attempted. */
export async function backupLegacyStore(
  storage: LegacyStorage = {
    async getItem(key) {
      const sqlite = await SQLiteStorage.getItem(key);
      return sqlite?.trim() ? sqlite : AsyncStorage.getItem(key);
    },
  },
): Promise<{ raw: string; backupUri?: string }> {
  const raw = (await storage.getItem(LEGACY_STORE_KEY)) ?? '';
  if (!raw) {
    return { raw };
  }
  if (!documentDirectory) throw new Error('Legacy migration backup unavailable: document directory is missing');

  const backupUri = documentDirectory + LEGACY_BACKUP_FILE;
  await writeAsStringAsync(backupUri, raw, { encoding: EncodingType.UTF8 });
  return { raw, backupUri };
}

/** Captures both storage layers before migration; SQLite KV remains authoritative. */
export async function backupLegacyStores() {
  const [sqliteRaw, asyncRaw] = await Promise.all([SQLiteStorage.getItem(LEGACY_STORE_KEY), AsyncStorage.getItem(LEGACY_STORE_KEY)]);
  // SQLite KV is authoritative when it contains data; AsyncStorage is used only
  // when the KV copy is absent/empty. Keep each non-empty original recoverable.
  const selected = sqliteRaw?.trim() ? sqliteRaw : asyncRaw?.trim() ? asyncRaw : '';
  let backupUri: string | undefined;
  const backupUris: string[] = [];
  if (documentDirectory) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const writeBackup = async (label: string, raw: string | null) => {
      if (!raw?.trim()) return undefined;
      const path = `${documentDirectory}${LEGACY_BACKUP_FILE.replace('.json', `-${label}-${stamp}-${fingerprint([raw])}.json`)}`;
      await writeAsStringAsync(path, raw, { encoding: EncodingType.UTF8 });
      return path;
    };
    const sqliteUri = await writeBackup('sqlite-kv', sqliteRaw);
    const asyncUri = await writeBackup('async-storage', asyncRaw);
    if (sqliteUri) backupUris.push(sqliteUri);
    if (asyncUri) backupUris.push(asyncUri);
    backupUri = sqliteUri ?? asyncUri;
  } else if (selected) {
    throw new Error('Legacy migration backup unavailable: document directory is missing');
  }
  return { raw: selected, sqliteRaw, asyncRaw, backupUri, backupUris };
}


export async function importLegacySnapshotInTransaction(db: SQLiteDatabase, raw: string, secondaryRaw = ''): Promise<LegacyImportReport> {
  const now = new Date().toISOString();
  const plan = buildLegacyPlan(raw, now);
  const primary = parseLegacySnapshot(raw);
  const databaseNovels = await listNovels(db);
  const knownIds = new Set(databaseNovels.map((novel) => novel.id));
  const sourceIds = new Set(plan.novels.map((novel) => String(novel.id)));
  // The second archive can enrich only DB-only IDs. It cannot restore an old deleted work.
  const secondary = parseLegacySnapshot(secondaryRaw);
  const supplemental = Array.isArray(secondary.novels) ? secondary.novels.map(record).filter((novel) => knownIds.has(String(novel.id)) && !sourceIds.has(String(novel.id))) : [];
  for (const row of databaseNovels) if (!sourceIds.has(row.id)) {
    const stored = record(JSON.parse(row.jsonExtra));
    const databaseNovel = { ...stored, id: row.id, name: row.name, worldName: row.worldName, worldEra: row.worldEra, worldConflict: row.worldConflict, worldTone: row.worldTone, writingStyle: row.writingStyle, createdAt: row.createdAt, updatedAt: row.updatedAt };
    if (!supplemental.some((novel) => novel.id === row.id)) plan.novels.push(databaseNovel);
    // A DB-only parent can still have legacy top-level entities in the
    // selected KV snapshot. Re-plan those entities for this known id, while
    // never adding a parent that existed only in the old archive.
    const topLevel = {
      ...primary,
      novels: [databaseNovel],
      novelConversations: { [row.id]: record(primary.novelConversations)[row.id] },
      novelConversationMeta: { [row.id]: record(primary.novelConversationMeta)[row.id] },
      novelWorldSessions: Object.fromEntries(Object.entries(record(primary.novelWorldSessions)).filter(([scope]) => scope === row.id || scope.startsWith(row.id + '::'))),
      novelSlotBooks: Object.fromEntries(Object.entries(record(primary.novelSlotBooks)).filter(([scope]) => scope === row.id || scope.startsWith(row.id + '::'))),
      novelInspirationChats: { [row.id]: record(primary.novelInspirationChats)[row.id] },
    };
    const extra = buildLegacyPlan(JSON.stringify(topLevel), now);
    plan.entities.push(...extra.entities);
  }
  if (supplemental.length) {
    const extra = buildLegacyPlan(JSON.stringify({ ...secondary, novels: supplemental }), now);
    // The selected KV may contain sessions for a parent present only in SQL.
    // Keep each of its snapshots whole; never append an older archive's tail.
    const primarySnapshots = plan.entities.filter((entity) => entity.table === 'novel_slot_snapshot_counts')
      .map((entity) => entity.key as LegacySnapshotKey);
    plan.novels.push(...extra.novels);
    plan.entities.push(...extra.entities.filter((entity) => !isPreservedSnapshot(entity, primarySnapshots)));
  }
  const manifest: LegacyEntity[] = plan.novels.map((novel) => ({ table: 'novels', key: { id: String(novel.id) }, row: { id: String(novel.id) } }));
  manifest.push(...plan.entities.map((entity) => ({ ...entity, row: Object.fromEntries(Object.entries(entity.row).filter(([key]) => ['novel_id', 'world_id', 'character_id'].includes(key))) })));
  const preservedSnapshots = await findPreservedSnapshots(db, plan.entities);
  const insertedCounts: Record<string, number> = {};
  for (const novel of plan.novels) {
    const id = String(novel.id), existing = await getNovel(db, id);
    if (existing && (existing.aggregateSchemaVersion ?? 0) >= 1) continue;
    const stored = existing ? record(JSON.parse(existing.jsonExtra)) : {};
    const source = aggregateMetadata(novel);
    const sourceTime = Date.parse(String(novel.updatedAt ?? ''));
    const storedTime = Date.parse(existing?.updatedAt ?? '');
    const storedWins = existing && (!Number.isFinite(sourceTime) || (Number.isFinite(storedTime) && storedTime >= sourceTime));
    const rowMetadata = existing ? { id: existing.id, name: existing.name, worldName: existing.worldName, worldEra: existing.worldEra, worldConflict: existing.worldConflict, worldTone: existing.worldTone, writingStyle: existing.writingStyle, createdAt: existing.createdAt, updatedAt: existing.updatedAt } : {};
    const merged: Record<string, unknown> = storedWins ? { ...source, ...stored, ...rowMetadata } : { ...stored, ...rowMetadata, ...source };
    merged.schema = 'novel-metadata-v3'; merged.loreStorage = 'tables';
    const revision = Number(novel.canonRevision ?? 0);
    const keepAnalysis = existing && ((existing.canonRevision ?? 0) >= revision || !novel.novelStoryAnalysis);
    await upsertNovel(db, { id, name: String(merged.name ?? '未命名小说'), worldName: String(merged.worldName ?? ''), worldEra: String(merged.worldEra ?? ''), worldConflict: String(merged.worldConflict ?? ''), worldTone: String(merged.worldTone ?? ''), writingStyle: String(merged.writingStyle ?? ''), createdAt: String(merged.createdAt ?? now), updatedAt: String(merged.updatedAt ?? now), jsonExtra: JSON.stringify(merged), storyAnalysisJson: keepAnalysis ? existing.storyAnalysisJson : novel.novelStoryAnalysis ? JSON.stringify(novel.novelStoryAnalysis) : '', canonRevision: Math.max(existing?.canonRevision ?? 0, revision), aggregateSchemaVersion: 1, storageRevision: (existing?.storageRevision ?? 0) + 1 });
    insertedCounts.novels = (insertedCounts.novels ?? 0) + (existing ? 0 : 1);
  }
  // V1 imported these two types without an index; normalize them so all readers see them.
  const unindexed = await db.getAllAsync<{ id: string; novelId: string; worldId: string; kind: string }>("SELECT id, novel_id AS novelId, world_id AS worldId, memory_type AS kind FROM memories WHERE memory_type IN ('short_term', 'mid_term') ORDER BY created_at, id");
  const indices = new Map<string, number>();
  for (const row of unindexed) {
    const group = JSON.stringify([row.novelId, row.worldId, row.kind]);
    let index = indices.get(group) ?? 0;
    while (await db.getFirstAsync('SELECT id FROM memories WHERE novel_id = ? AND world_id = ? AND memory_type = ?', row.novelId, row.worldId, row.kind + '_' + index)) index++;
    await db.runAsync('UPDATE memories SET memory_type = ? WHERE id = ?', row.kind + '_' + index, row.id);
    indices.set(group, index + 1);
  }
  for (const entity of plan.entities) if (!isPreservedSnapshot(entity, preservedSnapshots) && await insertLegacyEntity(db, entity)) insertedCounts[entity.table] = (insertedCounts[entity.table] ?? 0) + 1;
  const sourceCounts: Record<string, number> = {};
  for (const entity of manifest) sourceCounts[entity.table] = (sourceCounts[entity.table] ?? 0) + 1;
  return { novels: sourceCounts.novels ?? 0, chapters: sourceCounts.chapters ?? 0, messages: sourceCounts.messages ?? 0, memories: sourceCounts.memories ?? 0, fingerprint: fingerprint([raw, secondaryRaw]), manifest, sourceCounts, insertedCounts, preservedSnapshots };
}

export async function importLegacySnapshot(db: SQLiteDatabase, raw: string) {
  return runDatabaseWrite(db, (tx) => importLegacySnapshotInTransaction(tx, raw));
}
