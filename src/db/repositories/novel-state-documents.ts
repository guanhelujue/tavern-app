import type { SQLiteDatabase } from 'expo-sqlite';

import type { Novel } from '@/types/tavern';

export const NOVEL_STATE_COLLECTIONS = {
  chapterBackups: ['novel_chapter_backups', 'id'],
  novelForecasts: ['novel_forecasts', 'forecastId'],
  novelContinuationPlans: ['novel_continuation_plans', 'planId'],
  novelBranches: ['novel_branches', 'branchId'],
  novelStorySnapshots: ['novel_story_snapshots', 'snapshotId'],
  novelGenerationJobs: ['novel_generation_jobs', 'jobId'],
  novelRewriteAudits: ['novel_rewrite_audits', 'auditId'],
  audits: ['novel_chapter_audits', 'id'],
} as const;

export type CollectionKey = keyof typeof NOVEL_STATE_COLLECTIONS;

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export async function replaceNovelStateDocuments(db: SQLiteDatabase, novel: Novel) {
  for (const [key, [table, idKey]] of Object.entries(NOVEL_STATE_COLLECTIONS) as [CollectionKey, readonly [string, string]][]) {
    const values = (novel[key] ?? []) as unknown[];
    await db.runAsync(`DELETE FROM ${table} WHERE novel_id = ?`, novel.id);
    for (let index = 0; index < values.length; index += 1) {
      const value = recordOf(values[index]);
      const id = String(value[idKey] ?? value.id ?? `${novel.id}:${key}:${index}`);
      const createdAt = String(value.createdAt ?? value.startedAt ?? novel.createdAt);
      const updatedAt = String(value.updatedAt ?? value.createdAt ?? novel.updatedAt);
      const stateVersion = Number(value.stateVersion ?? novel.novelStoryAnalysis?.stateVersion ?? 0);
      if (table === 'novel_generation_jobs') {
        await db.runAsync(
          `INSERT INTO ${table} (id, novel_id, state_version, created_at, updated_at, content_json, status) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          id, novel.id, Number.isFinite(stateVersion) ? stateVersion : 0, createdAt, updatedAt,
          JSON.stringify(values[index]), String(value.status ?? ''),
        );
      } else {
        await db.runAsync(
          `INSERT INTO ${table} (id, novel_id, state_version, created_at, updated_at, content_json) VALUES (?, ?, ?, ?, ?, ?)`,
          id, novel.id, Number.isFinite(stateVersion) ? stateVersion : 0, createdAt, updatedAt, JSON.stringify(values[index]),
        );
      }
    }
  }
}

/** Incremental checkpoint for one or more dirty document collections. */
export async function saveNovelStateDocuments(db: SQLiteDatabase, novel: Novel, dirty: readonly CollectionKey[]) {
  for (const key of dirty) {
    const [table, idKey] = NOVEL_STATE_COLLECTIONS[key];
    const existing = await db.getAllAsync<{ id: string; json: string }>(
      `SELECT id, content_json AS json FROM ${table} WHERE novel_id = ?`, novel.id);
    const remaining = new Map(existing.map((row) => [row.id, row.json]));
    const values = novel[key] ?? [];
    for (let index = 0; index < values.length; index++) {
      const record = recordOf(values[index]);
      const id = String(record[idKey] ?? record.id ?? `${novel.id}:${key}:${index}`);
      const json = JSON.stringify(values[index]);
      const old = remaining.get(id);
      remaining.delete(id);
      if (old === json) continue;
      const createdAt = String(record.createdAt ?? record.startedAt ?? novel.createdAt);
      const updatedAt = String(record.updatedAt ?? record.createdAt ?? novel.updatedAt);
      const stateVersion = Number(record.stateVersion ?? novel.novelStoryAnalysis?.stateVersion ?? 0);
      const statusColumn = key === 'novelGenerationJobs' ? ', status' : '';
      const statusPlaceholder = key === 'novelGenerationJobs' ? ', ?' : '';
      const statusUpdate = key === 'novelGenerationJobs' ? ', status=excluded.status' : '';
      await db.runAsync(
        `INSERT INTO ${table} (id, novel_id, state_version, created_at, updated_at, content_json${statusColumn}) VALUES (?, ?, ?, ?, ?, ?${statusPlaceholder}) ON CONFLICT(id) DO UPDATE SET state_version=excluded.state_version, updated_at=excluded.updated_at, content_json=excluded.content_json${statusUpdate}`,
        id, novel.id, Number.isFinite(stateVersion) ? stateVersion : 0, createdAt, updatedAt, json,
        ...(key === 'novelGenerationJobs' ? [String(record.status ?? '')] : []),
      );
    }
    for (const id of remaining.keys()) await db.runAsync(`DELETE FROM ${table} WHERE novel_id = ? AND id = ?`, novel.id, id);
  }
}

/** Import-only append operation. Existing ids are immutable; an id owned by a
 * different novel is a hard collision instead of being silently ignored. */
export async function insertMissingNovelStateDocuments(db: SQLiteDatabase, novel: Novel, keys?: readonly CollectionKey[]) {
  const selected = keys ?? (Object.keys(NOVEL_STATE_COLLECTIONS) as CollectionKey[]);
  for (const key of selected) {
    const [table, idKey] = NOVEL_STATE_COLLECTIONS[key];
    const values = (novel[key] ?? []) as unknown[];
    for (let index = 0; index < values.length; index += 1) {
      const record = recordOf(values[index]);
      const id = String(record[idKey] ?? record.id ?? `${novel.id}:${key}:${index}`);
      const collision = await db.getFirstAsync<{ novelId: string }>(`SELECT novel_id AS novelId FROM ${table} WHERE id = ?`, id);
      if (collision && collision.novelId !== novel.id) {
        throw new Error(`State document id ${id} belongs to ${collision.novelId}, not ${novel.id}`);
      }
      if (collision) continue;
      const createdAt = String(record.createdAt ?? record.startedAt ?? novel.createdAt);
      const updatedAt = String(record.updatedAt ?? record.createdAt ?? novel.updatedAt);
      const stateVersion = Number(record.stateVersion ?? novel.novelStoryAnalysis?.stateVersion ?? 0);
      if (key === 'novelGenerationJobs') {
        await db.runAsync(`INSERT INTO ${table} (id, novel_id, state_version, created_at, updated_at, content_json, status) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, novel.id, Number.isFinite(stateVersion) ? stateVersion : 0, createdAt, updatedAt, JSON.stringify(values[index]), String(record.status ?? ''));
      } else {
        await db.runAsync(`INSERT INTO ${table} (id, novel_id, state_version, created_at, updated_at, content_json) VALUES (?, ?, ?, ?, ?, ?)`, id, novel.id, Number.isFinite(stateVersion) ? stateVersion : 0, createdAt, updatedAt, JSON.stringify(values[index]));
      }
    }
  }
}

export async function loadNovelStateDocuments(db: SQLiteDatabase, novelId: string) {
  const result: Partial<Novel> = {};
  for (const [key, [table]] of Object.entries(NOVEL_STATE_COLLECTIONS) as [CollectionKey, readonly [string, string]][]) {
    const rows = await db.getAllAsync<{ contentJson: string }>(
      `SELECT content_json AS contentJson FROM ${table} WHERE novel_id = ? ORDER BY ${
        key === 'chapterBackups' ? 'created_at ASC, rowid ASC' : 'updated_at DESC'
      }`, novelId,
    );
    result[key] = rows.map((row) => {
      try { return JSON.parse(row.contentJson); }
      catch { throw new Error(`作品 ${novelId} 的 ${key} 文档已损坏。`); }
    }) as never;
  }
  return result;
}
