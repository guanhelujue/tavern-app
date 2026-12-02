import { Platform } from 'react-native';

import { getAppDatabase } from '@/db/database';
import { backupLegacyStores, importLegacySnapshotInTransaction, type LegacyImportReport } from '@/db/legacy-import';
import { runDatabaseWrite } from '@/db/transaction';
import { validateLegacyEntities } from '@/db/legacy-migration-plan';
import type { MigrationMarkerRow, MigrationMarkerStatus } from '@/db/types';

export const LEGACY_MIGRATION_MARKER_ID = 'native-novel-repository-v1';

export type MigrationCoordinatorResult = {
  status: MigrationMarkerStatus | 'web-fallback';
  report?: Omit<LegacyImportReport, 'backupUri'> & { backupUri?: string };
  errorMessage?: string;
};

function nowIso() {
  return new Date().toISOString();
}

async function readMarker(db: Awaited<ReturnType<typeof getAppDatabase>>) {
  return db.getFirstAsync<MigrationMarkerRow>(
    'SELECT id, status, source_version AS sourceVersion, started_at AS startedAt, ' +
      'completed_at AS completedAt, error_message AS errorMessage, report_json AS reportJson ' +
      'FROM migration_markers WHERE id = ?',
    LEGACY_MIGRATION_MARKER_ID,
  );
}

async function writeMarker(
  db: Awaited<ReturnType<typeof getAppDatabase>>,
  input: {
    status: MigrationMarkerStatus;
    sourceVersion: number;
    startedAt?: string | null;
    completedAt?: string | null;
    errorMessage?: string | null;
    reportJson?: string | null;
  },
) {
  await db.runAsync(
    'INSERT INTO migration_markers ' +
      '(id, status, source_version, started_at, completed_at, error_message, report_json) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET status = excluded.status, source_version = excluded.source_version, ' +
      'started_at = excluded.started_at, completed_at = excluded.completed_at, ' +
      'error_message = excluded.error_message, report_json = excluded.report_json',
    LEGACY_MIGRATION_MARKER_ID,
    input.status,
    input.sourceVersion,
    input.startedAt ?? null,
    input.completedAt ?? null,
    input.errorMessage ?? null,
    input.reportJson ?? null,
  );
}

export async function validateImport(db: Awaited<ReturnType<typeof getAppDatabase>>, report: LegacyImportReport) {
  await validateLegacyEntities(db, report.manifest, report.preservedSnapshots);
  const invalid = await db.getFirstAsync<{ id: string }>(
    "SELECT id FROM novels WHERE aggregate_schema_version < 1 OR json_valid(json_extra) = 0 OR json_extract(json_extra, '$.schema') != 'novel-metadata-v3' OR json_extract(json_extra, '$.schema') IS NULL LIMIT 1");
  if (invalid) throw new Error('迁移验证失败：作品聚合不完整 ' + invalid.id);
  return report.sourceCounts;
}

function parseReport(reportJson: string | null | undefined) {
  if (!reportJson) {
    return undefined;
  }
  try {
    return JSON.parse(reportJson) as MigrationCoordinatorResult['report'];
  } catch {
    return undefined;
  }
}

/**
 * Runs the one-time legacy import with a durable marker. Failed imports are
 * observable and can be retried; the legacy AsyncStorage value is never
 * deleted by this coordinator.
 */
async function migrate(): Promise<MigrationCoordinatorResult> {
  if (Platform.OS === 'web') {
    return { status: 'web-fallback' };
  }

  const db = await getAppDatabase();
  const marker = await readMarker(db);
  if (marker?.status === 'validated') {
    return { status: 'validated', report: parseReport(marker.reportJson) };
  }

  const startedAt = nowIso();
  await runDatabaseWrite(db, (tx) => writeMarker(tx, {
    status: 'running',
    sourceVersion: 1,
    startedAt,
    completedAt: null,
    errorMessage: null,
  }));

  try {
    const backup = await backupLegacyStores();
    const result = await runDatabaseWrite(db, async (transaction) => {
      const imported = await importLegacySnapshotInTransaction(transaction, backup.raw, backup.sqliteRaw?.trim() ? backup.asyncRaw ?? '' : '');
      const totals = await validateImport(transaction, imported);
      const report = { ...imported, backupUri: backup.backupUri, backupUris: backup.backupUris, totals };
      await writeMarker(transaction, { status: 'validated', sourceVersion: 1, startedAt, completedAt: nowIso(), errorMessage: null, reportJson: JSON.stringify(report) });
      return { imported, report };
    });
    return { status: 'validated', report: result.report };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await runDatabaseWrite(db, (tx) => writeMarker(tx, {
      status: 'failed',
      sourceVersion: 1,
      startedAt,
      completedAt: null,
      errorMessage,
    }));
    throw new Error(`Legacy migration failed and is retryable: ${errorMessage}`);
  }
}

let running: Promise<MigrationCoordinatorResult> | undefined;
export function runMigrationCoordinator(): Promise<MigrationCoordinatorResult> {
  if (running) return running;
  const operation = migrate(); running = operation;
  void operation.then(() => { running = undefined; }, () => { running = undefined; });
  return operation;
}
