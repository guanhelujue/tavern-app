import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from './migrations';
import { importLegacySnapshot } from './legacy-import';
import { LEGACY_MIGRATION_MARKER_ID, runMigrationCoordinator, validateImport } from './migration-coordinator';
import { waitForDatabaseWrites } from './transaction';
import { persistNovelMetadata } from './novel-write-repository';
import { listNovelAggregates } from './novel-repository';
import type { Novel } from '@/types/tavern';
import { readSlotBook } from './novel-session-repository';

const source = vi.hoisted(() => ({ sqlite: null as string | null, async: null as string | null, db: null as SQLiteDatabase | null, failMarker: false, backups: [] as [string, string][] }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-sqlite/kv-store', () => ({ default: { getItem: async () => source.sqlite } }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => source.async } }));
vi.mock('expo-file-system/legacy', () => ({ documentDirectory: 'file:///archive/', EncodingType: { UTF8: 'utf8' }, writeAsStringAsync: async (path: string, content: string) => { source.backups.push([path, content]); } }));
vi.mock('./database', () => ({ getAppDatabase: async () => source.db }));
let raw: DatabaseSync;
const now = '2026-11-25T00:00:00Z';
const message = (id: string) => ({ id, role: 'assistant', content: id, status: 'complete', createdAt: now, updatedAt: now });
function snapshot(name = 'source') {
  const slot = { id: 'slot', name: 'checkpoint', createdAt: now, updatedAt: now, lastMessageAt: now, messages: [message('saved')], memory: '', longTermMemory: '', midTermMemories: [], shortTermMemories: [], title: 'checkpoint' };
  return { state: { novels: [{ id: 'novel', name, updatedAt: now, createdAt: now, cast: [{ id: 'person', name: 'Person', biographies: [{ id: 'bio', title: 'bio', request: '', content: 'biography', createdAt: now, updatedAt: now }] }], chapters: [{ id: 'chapter', index: 8, title: 'chapter', content: 'body' }], novelBranches: [{ branchId: 'branch', chapters: [], title: 'branch' }], loreEntries: [{ id: 'lore', name: 'place', content: 'lore' }], projectBrief: { premise: 'keep premise' }, characterDossiers: [{ id: 'dossier', secret: 'keep dossier' }], mainPlot: 'keep plot' }], novelConversations: { novel: [message('message')] }, novelConversationMeta: { novel: { novelId: 'novel', updatedAt: now, longTermMemory: 'long', midTermMemories: ['mid'], shortTermMemories: ['short'], contextLength: 42 } }, novelSlotBooks: { novel: { activeSlotId: 'slot', slots: [slot], previousSnapshot: null } }, novelWorldSessions: { 'novel::world': { messages: [message('world-message')], meta: { novelId: 'novel', updatedAt: now, longTermMemory: 'world memory', midTermMemories: [], shortTermMemories: [] } } }, novelInspirationChats: { novel: [{ id: 'idea', content: 'idea' }] } } };
}
beforeEach(async () => {
  source.sqlite = null; source.async = null; source.failMarker = false; source.backups = [];
  raw = new DatabaseSync(':memory:');
  const db = {
    execAsync: async (sql: string) => raw.exec(sql),
    getFirstAsync: async (sql: string, ...params: SQLInputValue[]) => raw.prepare(sql).get(...params) ?? null,
    getAllAsync: async (sql: string, ...params: SQLInputValue[]) => raw.prepare(sql).all(...params),
    runAsync: async (sql: string, ...params: SQLInputValue[]) => {
      if (source.failMarker && sql.startsWith('INSERT INTO migration_markers') && params.includes('validated')) throw new Error('injected marker failure');
      return raw.prepare(sql).run(...params);
    },
    withTransactionAsync: async (task: () => Promise<void>) => { raw.exec('BEGIN'); try { await task(); raw.exec('COMMIT'); } catch (error) { raw.exec('ROLLBACK'); throw error; } },
  } as unknown as SQLiteDatabase;
  source.db = db;
  await migrateDatabase(db);
});
afterEach(async () => { await waitForDatabaseWrites(); raw.close(); });

describe('production native migration safety', () => {
  it('accepts an empty object archive but rejects malformed workspace containers', async () => {
    source.sqlite = '{}';
    await expect(runMigrationCoordinator()).resolves.toMatchObject({ status: 'validated' });
    raw.exec('DELETE FROM migration_markers');
    source.sqlite = '{"state":{"novels":{}}}';
    await expect(runMigrationCoordinator()).rejects.toThrow('旧作品列表必须为数组');
    expect(raw.prepare('SELECT status FROM migration_markers').get()?.status).toBe('failed');
  });
  it('rebases disjoint metadata edits and restores aggregates without recursively embedding SQL columns', async () => {
    const book = { ...snapshot().state.novels[0], worldName: '', worldEra: '', worldConflict: '', worldTone: '', writingStyle: '', loreMaps: [] } as unknown as Novel;
    await persistNovelMetadata(book);
    await Promise.all([
      persistNovelMetadata({ ...book, name: 'renamed' }, book),
      persistNovelMetadata({ ...book, worldTone: 'new tone' }, book),
    ]);
    const [restored] = await listNovelAggregates(source.db!);
    expect(restored).toMatchObject({ name: 'renamed', worldTone: 'new tone', projectBrief: { premise: 'keep premise' } });
    expect(restored).not.toHaveProperty('jsonExtra');
    expect(restored).not.toHaveProperty('storyAnalysisJson');
    await persistNovelMetadata(restored as unknown as Novel);
    const metadata = JSON.parse(String(raw.prepare('SELECT json_extra FROM novels').get()?.json_extra));
    expect(metadata).not.toHaveProperty('jsonExtra');
    expect(metadata.schema).toBe('novel-metadata-v3');
  });

  it('imports every domain and validates its real source identity including world ownership', async () => {
    const report = await importLegacySnapshot(source.db!, JSON.stringify(snapshot()));
    await validateImport(source.db!, report);
    expect(raw.prepare("SELECT chapter_index FROM chapters WHERE id='chapter'").get()?.chapter_index).toBe(8);
    for (const table of ['novel_branches', 'character_biographies', 'novel_lore_entries', 'novel_slot_books', 'novel_slot_messages', 'novel_slot_snapshot_counts', 'novel_workspace_documents']) expect(Number(raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n)).toBeGreaterThan(0);
    expect(raw.prepare("SELECT world_id FROM messages WHERE id='world-message'").get()?.world_id).toBe('world');
    expect(raw.prepare("SELECT content FROM memories WHERE memory_type='short_term_0'").get()?.content).toBe('short');
    const metadata = JSON.parse(String(raw.prepare("SELECT json_extra FROM novels WHERE id='novel'").get()?.json_extra));
    expect(metadata).toMatchObject({ schema: 'novel-metadata-v3', projectBrief: { premise: 'keep premise' }, mainPlot: 'keep plot' });
    expect(metadata.cast[0].biographies).toBeUndefined();
    const count = report.manifest.length;
    const repeat = await importLegacySnapshot(source.db!, JSON.stringify(snapshot()));
    expect(repeat.manifest).toHaveLength(count);
    expect(Object.values(repeat.insertedCounts).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('keeps newer SQL values and byte-identical memories when the native KV is stripped', async () => {
    await importLegacySnapshot(source.db!, JSON.stringify(snapshot('new SQL')));
    raw.exec("UPDATE novels SET aggregate_schema_version=0, updated_at='2026-11-26T00:00:00Z', json_extra=json_set(json_extra,'$.schema','novel-metadata-v2'); UPDATE chapters SET content='new body'; UPDATE character_biographies SET content='new biography';");
    const memoryBefore = raw.prepare('SELECT * FROM memories ORDER BY id').all();
    const metaBefore = raw.prepare('SELECT * FROM novel_conversation_state ORDER BY world_id').all();
    const old = snapshot('old KV'); old.state.novelConversationMeta.novel.longTermMemory = ''; old.state.novelConversationMeta.novel.midTermMemories = []; old.state.novelConversationMeta.novel.shortTermMemories = [];
    old.state.novelWorldSessions['novel::world'].meta.longTermMemory = '';
    await importLegacySnapshot(source.db!, JSON.stringify(old));
    expect(raw.prepare('SELECT * FROM memories ORDER BY id').all()).toEqual(memoryBefore);
    expect(raw.prepare('SELECT * FROM novel_conversation_state ORDER BY world_id').all()).toEqual(metaBefore);
    expect(raw.prepare("SELECT name FROM novels WHERE id='novel'").get()?.name).toBe('new SQL');
    expect(raw.prepare("SELECT content FROM chapters WHERE id='chapter'").get()?.content).toBe('new body');
    expect(raw.prepare("SELECT content FROM character_biographies WHERE id='bio'").get()?.content).toBe('new biography');
    expect(raw.prepare("SELECT json_extract(json_extra,'$.schema') AS s FROM novels").get()?.s).toBe('novel-metadata-v3');
  });

  it('backs up both originals, selects SQLite KV, and rolls back entities when validated cannot be written', async () => {
    source.sqlite = JSON.stringify(snapshot('SQLite KV'));
    source.async = JSON.stringify(snapshot('AsyncStorage'));
    source.failMarker = true;
    await expect(runMigrationCoordinator()).rejects.toThrow('injected marker failure');
    expect(raw.prepare('SELECT COUNT(*) AS n FROM novels').get()?.n).toBe(0);
    expect(raw.prepare('SELECT status FROM migration_markers WHERE id=?').get(LEGACY_MIGRATION_MARKER_ID)?.status).toBe('failed');
    expect(source.backups.map(([, content]) => content)).toEqual([source.sqlite, source.async]);
    source.failMarker = false;
    const result = await runMigrationCoordinator();
    expect(result.report?.backupUris).toHaveLength(2);
    expect(raw.prepare('SELECT name FROM novels').get()?.name).toBe('SQLite KV');
    const backups = source.backups.length;
    await runMigrationCoordinator();
    expect(source.backups).toHaveLength(backups);
  });

  it('upgrades DB-only rows, enriches only existing IDs from the secondary archive', async () => {
    raw.exec("INSERT INTO novels(id,name,created_at,updated_at,json_extra) VALUES ('novel','DB-only','2026-11-26','2026-11-26','{}')");
    source.sqlite = JSON.stringify({ state: { novels: [] } });
    const fallback = snapshot('secondary');
    fallback.state.novels.push({ ...fallback.state.novels[0], id: 'deleted' });
    source.async = JSON.stringify(fallback);
    await runMigrationCoordinator();
    expect(raw.prepare('SELECT id FROM novels ORDER BY id').all()).toEqual([{ id: 'novel' }]);
    const row = raw.prepare('SELECT name,json_extra FROM novels').get()!;
    expect(row.name).toBe('DB-only');
    expect(JSON.parse(String(row.json_extra))).toMatchObject({ schema: 'novel-metadata-v3', projectBrief: { premise: 'keep premise' } });
  });

  it('preserves complete SQL slot and previous snapshots while importing a missing slot', async () => {
    const original = snapshot();
    Object.assign(original.state.novelSlotBooks.novel, { previousSnapshot: { ...original.state.novelSlotBooks.novel.slots[0], id: 'previous', messages: [message('previous-sql')] } });
    await importLegacySnapshot(source.db!, JSON.stringify(original));
    const before = await readSlotBook(source.db!, 'novel', 'legacy');
    const old = snapshot();
    old.state.novelSlotBooks.novel.slots[0].messages.push(message('legacy-tail'));
    Object.assign(old.state.novelSlotBooks.novel, { previousSnapshot: { ...old.state.novelSlotBooks.novel.slots[0], id: 'previous' } });
    old.state.novelSlotBooks.novel.slots.push({ ...old.state.novelSlotBooks.novel.slots[0], id: 'new-slot', messages: [message('new')] });
    source.sqlite = JSON.stringify(old);
    const result = await runMigrationCoordinator();
    const after = await readSlotBook(source.db!, 'novel', 'legacy');
    expect(after?.slots[0]).toEqual(before?.slots[0]);
    expect(after?.previousSnapshot).toEqual(before?.previousSnapshot);
    expect(after?.slots[1].messages.map((item) => item.id)).toEqual(['new']);
    expect(result.report?.preservedSnapshots).toHaveLength(2);
    expect(result.report?.manifest.some((item) => item.table === 'novel_slot_messages' && item.key.position === 1)).toBe(true);
    expect(result.report?.manifest.every((item) => !('message_json' in item.row) && !('content' in item.row))).toBe(true);
  });

  it('keeps primary sessions for a DB-only parent while supplementing its metadata from the older archive', async () => {
    raw.exec("INSERT INTO novels(id,name,created_at,updated_at,json_extra) VALUES ('novel','DB-only','2026-11-26','2026-11-26','{}')");
    const primary = snapshot();
    primary.state.novels = [];
    primary.state.novelConversations.novel[0].content = 'current primary';
    const secondary = snapshot();
    secondary.state.novelConversations.novel[0].content = 'old secondary';
    secondary.state.novelSlotBooks.novel.slots[0].messages.push(message('stale-tail'));
    source.sqlite = JSON.stringify(primary);
    source.async = JSON.stringify(secondary);
    await runMigrationCoordinator();
    expect(raw.prepare("SELECT content FROM messages WHERE id='message'").get()?.content).toBe('current primary');
    expect((await readSlotBook(source.db!, 'novel', 'legacy'))?.slots[0].messages.map((item) => item.id)).toEqual(['saved']);
    expect(JSON.parse(String(raw.prepare('SELECT json_extra FROM novels').get()?.json_extra)).projectBrief).toEqual({ premise: 'keep premise' });
  });

  it('maps retired live, parked and composite world histories without mixing their owners', async () => {
    const old = snapshot();
    Object.assign(old.state.novels[0], { quickTravel: { activeWorldId: 'active', worlds: [{ id: 'active' }] } });
    Object.assign(old.state.novelWorldSessions, { novel: { messages: [message('parked')], meta: { novelId: 'novel', longTermMemory: 'parked-memory' } } });
    source.sqlite = JSON.stringify(old);
    await runMigrationCoordinator();
    expect(raw.prepare('SELECT id,world_id FROM messages ORDER BY id').all()).toEqual([
      { id: 'message', world_id: 'active' }, { id: 'parked', world_id: 'legacy' }, { id: 'world-message', world_id: 'world' },
    ]);
    expect(raw.prepare("SELECT content FROM memories WHERE world_id='legacy' AND memory_type='long_term'").get()?.content).toBe('parked-memory');
    expect(raw.prepare("SELECT content FROM memories WHERE world_id='active' AND memory_type='long_term'").get()?.content).toBe('long');
  });

  it('retains primary top-level data for DB-only parents and archives facts without inventing events', async () => {
    raw.exec("INSERT INTO novels(id,name,created_at,updated_at,json_extra) VALUES ('novel','DB-only','2026-11-26','2026-11-26','{}')");
    const old = snapshot();
    Object.assign(old.state.novels[0], { novelStoryFacts: [{ id: 'fact', locked: true, contentJson: '{"rule":"keep"}' }] });
    source.sqlite = JSON.stringify(old);
    await runMigrationCoordinator();
    const report = JSON.parse(String(raw.prepare('SELECT report_json FROM migration_markers').get()?.report_json));
    expect(report.manifest.some((item: { key: { kind?: string } }) => item.key.kind === 'legacy-facts')).toBe(true);
    expect(JSON.parse(String(raw.prepare("SELECT content_json FROM novel_workspace_documents WHERE kind='legacy-facts'").get()?.content_json))[0].locked).toBe(true);
    raw.exec('DELETE FROM migration_markers; DELETE FROM messages; DELETE FROM novel_slot_books; DELETE FROM novel_slot_messages; DELETE FROM novel_slot_snapshot_counts;');
    old.state.novels = [];
    source.sqlite = JSON.stringify(old);
    await runMigrationCoordinator();
    expect(raw.prepare("SELECT id FROM messages WHERE id='message'").get()?.id).toBe('message');
    expect((await readSlotBook(source.db!, 'novel', 'legacy'))?.slots[0].messages[0].id).toBe('saved');
  });

  it('rejects corrupt existing snapshots instead of filling holes from an unrelated source', async () => {
    await importLegacySnapshot(source.db!, JSON.stringify(snapshot()));
    raw.exec("UPDATE novel_slot_messages SET position=2 WHERE snapshot_key='slot:slot'");
    source.sqlite = JSON.stringify(snapshot());
    await expect(runMigrationCoordinator()).rejects.toThrow('位置不完整');
    expect(raw.prepare('SELECT status FROM migration_markers').get()?.status).toBe('failed');
  });

  it('rejects an ID owned by another work and atomically undoes the new parent', async () => {
    raw.exec("INSERT INTO novels(id,name,created_at,updated_at) VALUES('other','other','now','now'); INSERT INTO chapters(id,novel_id,chapter_index,title,content,status,created_at,updated_at) VALUES('chapter','other',1,'','','draft','now','now')");
    await expect(importLegacySnapshot(source.db!, JSON.stringify(snapshot()))).rejects.toThrow('归属冲突');
    expect(raw.prepare("SELECT id FROM novels WHERE id='novel'").get()).toBeUndefined();
  });

  it('fails validation for a missing source entity even when unrelated totals could hide it', async () => {
    raw.exec("CREATE TRIGGER drop_imported_lore AFTER INSERT ON novel_lore_entries BEGIN DELETE FROM novel_lore_entries WHERE novel_id=new.novel_id AND id=new.id; END");
    source.async = JSON.stringify(snapshot());
    await expect(runMigrationCoordinator()).rejects.toThrow('novel_lore_entries');
    expect(raw.prepare('SELECT COUNT(*) AS n FROM novels').get()?.n).toBe(0);
    expect(raw.prepare('SELECT status FROM migration_markers').get()?.status).toBe('failed');
  });
});
