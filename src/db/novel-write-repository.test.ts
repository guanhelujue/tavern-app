import { describe, expect, it, vi } from 'vitest';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { Novel } from '@/types/tavern';
import { writeNovelMetadataInDatabase } from './novel-write-repository';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-sqlite', () => ({ openDatabaseAsync: vi.fn(), openDatabaseSync: vi.fn() }));

describe('writeNovelMetadataInDatabase', () => {
  it('writes full candidate metadata when previous is provided for a novel not yet in SQLite', async () => {
    const upserts: unknown[][] = [];
    const tx = {
      getFirstAsync: vi.fn(async () => null),
      runAsync: vi.fn(async (sql: string, ...params: unknown[]) => {
        if (sql.includes('INSERT INTO novels')) upserts.push(params);
        return { changes: 1, lastInsertRowId: 1 };
      }),
      getAllAsync: vi.fn(async () => []),
      execAsync: vi.fn(async () => undefined),
    } as unknown as SQLiteDatabase;

    const previous = {
      id: 'n1',
      name: '长夜书简',
      playerName: '沈砚舟',
      shortIntro: '旧简介',
      worldName: '玄冥界',
      worldEra: '',
      worldConflict: '',
      worldTone: '',
      writingStyle: '',
      createdAt: '2026-11-25T00:00:00.000Z',
      updatedAt: '2026-11-25T00:00:00.000Z',
      cast: [{ id: 'c1', name: '沈砚舟' }],
      chapters: [],
      loreEntries: [],
    } as unknown as Novel;
    const next = { ...previous, shortIntro: '新简介', updatedAt: '2026-11-25T00:01:00.000Z' };

    await writeNovelMetadataInDatabase(tx, next, false, previous);

    expect(upserts).toHaveLength(1);
    const jsonExtra = JSON.parse(String(upserts[0][9]));
    expect(jsonExtra).toMatchObject({
      id: 'n1',
      name: '长夜书简',
      playerName: '沈砚舟',
      shortIntro: '新简介',
      cast: [{ id: 'c1', name: '沈砚舟' }],
    });
  });
});
