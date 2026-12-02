import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { expect, it } from 'vitest';
import { markStoryFactsStaleByChapter } from './story-facts';

it('invalidates unlocked facts from a removed chapter onward within its book', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE chapters (id TEXT PRIMARY KEY, chapter_index INTEGER);
      CREATE TABLE story_events (id TEXT PRIMARY KEY, novel_id TEXT, chapter_id TEXT);
      CREATE TABLE story_facts (id TEXT PRIMARY KEY, novel_id TEXT, source_event_id TEXT, locked INTEGER, stale INTEGER DEFAULT 0, updated_at TEXT);
      INSERT INTO chapters VALUES ('early', 1), ('late', 3), ('other', 4);
      INSERT INTO story_events VALUES ('a', 'book', 'early'), ('b', 'book', 'removed'), ('c', 'book', 'late'), ('d', 'other', 'other');
      INSERT INTO story_facts (id, novel_id, source_event_id, locked) VALUES
        ('early', 'book', 'a', 0), ('target', 'book', 'b', 0), ('later', 'book', 'c', 0), ('locked', 'book', 'c', 1), ('other', 'other', 'd', 0);
    `);
    const adapter = { runAsync: async (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).run(...params) };
    await markStoryFactsStaleByChapter(adapter as unknown as Parameters<typeof markStoryFactsStaleByChapter>[0], 'book', 'removed', 2, 'now');
    expect(db.prepare('SELECT id FROM story_facts WHERE stale = 1 ORDER BY id').all().map(row => row.id)).toEqual(['later', 'target']);
  } finally {
    db.close();
  }
});
