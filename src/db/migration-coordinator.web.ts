import type { MigrationCoordinatorResult } from './migration-coordinator';

/** Web migration is handled by the IndexedDB repository, never native SQLite KV. */
export async function runMigrationCoordinator(): Promise<MigrationCoordinatorResult> {
  return { status: 'web-fallback' };
}
