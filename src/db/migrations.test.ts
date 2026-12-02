import { describe, expect, it, vi } from 'vitest';
import { loadNovelLore } from './repositories/novel-lore';
import { DatabaseSync } from 'node:sqlite';

import { migrateDatabase } from './migrations';

describe('database migration v19', () => {
  it('creates character biography storage when upgrading a v13 database', async () => {
    const statements: string[] = [];
    const db = {
      execAsync: vi.fn(async (sql: string) => { statements.push(sql); }),
      getFirstAsync: vi.fn(async () => ({ user_version: 13 })),
      withTransactionAsync: vi.fn(async (task: () => Promise<void>) => task()),
    } as never;

    const report = await migrateDatabase(db);

      expect(report).toEqual({ fromVersion: 13, toVersion: 19, appliedVersions: [14, 15, 16, 17, 18, 19] });
    expect(statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS character_biographies');
    expect(statements.join('\n')).toContain('PRAGMA user_version = 14');
    expect(statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS novel_slot_messages');
    expect(statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS novel_chapter_backups');
    expect(statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS novel_lore_entries');
  });

  it('upgrades a v15 database without changing existing books and is idempotent', async () => {
    const raw = new DatabaseSync(':memory:');
    const db = {
      execAsync: async (sql: string) => raw.exec(sql),
      getFirstAsync: async (sql: string) => raw.prepare(sql).get(),
      withTransactionAsync: async (task: () => Promise<void>) => {
        raw.exec('BEGIN');
        try { await task(); raw.exec('COMMIT'); } catch (error) { raw.exec('ROLLBACK'); throw error; }
      },
    } as unknown as Parameters<typeof migrateDatabase>[0];
    try {
      await migrateDatabase(db);
      raw.exec("DROP TABLE novel_chapter_backups; PRAGMA user_version = 15;");
      raw.exec("INSERT INTO novels (id, name, created_at, updated_at) VALUES ('existing', '保留原书', 'now', 'now')");
      expect(await migrateDatabase(db)).toEqual({ fromVersion: 15, toVersion: 19, appliedVersions: [16, 17, 18, 19] });
      expect(raw.prepare("SELECT name FROM novels WHERE id = 'existing'").get()?.name).toBe('保留原书');
      expect(raw.prepare('SELECT COUNT(*) AS count FROM novel_chapter_backups').get()?.count).toBe(0);
      expect(await migrateDatabase(db)).toEqual({ fromVersion: 19, toVersion: 19, appliedVersions: [] });
    } finally {
      raw.close();
    }
  });

  it('moves oversized legacy lore arrays inside SQLite and preserves empty/delete semantics', async () => {
    const raw = new DatabaseSync(':memory:');
    const db = {
      execAsync: async (sql: string) => raw.exec(sql),
      getFirstAsync: async (sql: string, ...args: (string | number)[]) => {
        const result = raw.prepare(sql).get(...args);
        if (typeof result?.content === 'string') expect(Buffer.byteLength(result.content)).toBeLessThan(1024 * 1024 + 1);
        return result;
      },
      getAllAsync: async (sql: string, ...args: (string | number)[]) => raw.prepare(sql).all(...args),
      prepareAsync: async (sql: string) => {
        const statement = raw.prepare(sql);
        return {
          executeAsync: async (...args: unknown[]) => ({ getFirstAsync: async <T>() => statement.get(...args as any[]) as T | null }),
          finalizeAsync: async () => undefined,
        };
      },
      withTransactionAsync: async (task: () => Promise<void>) => { raw.exec('BEGIN'); try { await task(); raw.exec('COMMIT'); } catch (error) { raw.exec('ROLLBACK'); throw error; } },
    } as unknown as Parameters<typeof migrateDatabase>[0];
    try {
      await migrateDatabase(db);
      raw.exec('DELETE FROM novels');
      const longContent = '长'.repeat(900_000);
      const legacy = JSON.stringify({ loreEntries: [{ name: '大词条', content: longContent }], loreMaps: [{ id: 'map-large', target: { kind: 'collection', id: 'atlas-location' }, scale: 'atlas', uri: 'novel-images/map.png', prompt: 'p', sourceHash: 'h', model: 'm', updatedAt: 'now', azgaar: { project: 'x'.repeat(2_100_000) } }] });
      raw.prepare("INSERT INTO novels (id, name, created_at, updated_at, json_extra) VALUES ('legacy', '旧', 'now', 'now', ?)").run(legacy);
      raw.exec('PRAGMA user_version = 16');
      await migrateDatabase(db);
      expect(raw.prepare("SELECT COUNT(*) AS count FROM novel_lore_entries WHERE novel_id = 'legacy'").get()?.count).toBe(1);
      expect(raw.prepare("SELECT COUNT(*) AS count FROM novel_lore_maps WHERE novel_id = 'legacy'").get()?.count).toBe(1);
      expect(JSON.parse(String(raw.prepare("SELECT json_extra FROM novels WHERE id = 'legacy'").get()?.json_extra))).not.toHaveProperty('loreEntries');
      const restored = await loadNovelLore(db, 'legacy');
      expect(restored.loreEntries[0]).toMatchObject({ id: 'lore-legacy-0', content: longContent });
      expect(restored.loreMaps[0]?.azgaar?.project?.length).toBe(2_100_000);
      raw.prepare("UPDATE novel_lore_entries SET content_json = ? WHERE id = 'lore-legacy-0'").run(JSON.stringify({ id: 'entry-large', name: '更新', content: '短' }));
      expect(JSON.parse(String(raw.prepare("SELECT content_json FROM novel_lore_entries WHERE id = 'lore-legacy-0'").get()?.content_json)).name).toBe('更新');
    } finally { raw.close(); }
  });
});
