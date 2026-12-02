import type { SQLiteDatabase } from 'expo-sqlite';
import { listNovels } from '@/db/repositories/novels';
import type { NovelRow } from '@/db/types';

type NovelAggregate = Record<string, unknown> & Pick<NovelRow, 'id' | 'name' | 'createdAt' | 'updatedAt'>;

function decode(row: NovelRow): NovelAggregate {
  let extra: Record<string, unknown>;
  try { extra = JSON.parse(row.jsonExtra) as Record<string, unknown>; }
  catch { throw new Error(`作品 ${row.id} 的聚合数据已损坏。`); }
  // Database columns and encoded JSON are repository details, never Novel fields.
  return { ...extra, id: row.id, name: row.name, worldName: row.worldName, worldEra: row.worldEra,
    worldConflict: row.worldConflict, worldTone: row.worldTone, writingStyle: row.writingStyle,
    createdAt: row.createdAt, updatedAt: row.updatedAt, canonRevision: row.canonRevision };
}

export async function listNovelAggregates(db: SQLiteDatabase) {
  return (await listNovels(db)).map(decode);
}
