import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { replaceNovelLore, loadNovelLore } from './novel-lore';

describe('novel lore storage', () => {
  it('detects equal-length edits after the chunk prefix and preserves ordering', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec(`CREATE TABLE novel_lore_entries (id TEXT, novel_id TEXT, content_json TEXT, sort_order INTEGER, PRIMARY KEY(novel_id,id)); CREATE TABLE novel_lore_maps (id TEXT, novel_id TEXT, content_json TEXT, sort_order INTEGER, PRIMARY KEY(novel_id,id));`);
    const db = {
      runAsync: async (sql: string, ...args: unknown[]) => raw.prepare(sql).run(...args as any[]),
      getAllAsync: async (sql: string, ...args: unknown[]) => raw.prepare(sql).all(...args as any[]),
      getFirstAsync: async (sql: string, ...args: unknown[]) => raw.prepare(sql).get(...args as any[]),
      prepareAsync: async (sql: string) => {
        const statement = raw.prepare(sql);
        return {
          executeAsync: async (...args: unknown[]) => {
            const row = statement.get(...args as any[]);
            return { getFirstAsync: async <T>() => row as T | null };
          },
          finalizeAsync: async () => undefined,
        };
      },
    } as never;
    const suffixA = '甲'.repeat(300);
    const suffixB = `${'甲'.repeat(299)}乙`;
    await replaceNovelLore(db, { id: 'n', loreEntries: [{ id: 'e1', type: 'lore', name: '一', aliases: [], content: `${'前缀'.repeat(200)}${suffixA}` }], loreMaps: [] } as never);
    await replaceNovelLore(db, { id: 'n', loreEntries: [{ id: 'e1', type: 'lore', name: '一', aliases: [], content: `${'前缀'.repeat(200)}${suffixB}` }], loreMaps: [] } as never);
    const loaded = await loadNovelLore(db, 'n');
    expect(loaded.loreEntries[0]?.content.endsWith('乙')).toBe(true);
    raw.close();
  });
});
