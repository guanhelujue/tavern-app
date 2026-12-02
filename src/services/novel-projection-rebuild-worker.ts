import { runNovelRequest } from './novel-coordinator';
import { runDatabaseWrite } from '@/db/transaction';
import { getAppDatabase } from '@/db/database';
import {
  claimAuditJob,
  completeAuditJob,
  failAuditJob,
  listRunnableAuditJobs,
} from '@/db/repositories/audit-outbox';
import { rebuildNovelStoryProjection } from '@/services/novel-story-projection';

/** Process only local canonical projection rebuild jobs. */
export async function processProjectionRebuildJobs(limit = 1) {
  const db = await getAppDatabase();
  const now = new Date();
  const jobs = await listRunnableAuditJobs(
    db,
    now.toISOString(),
    limit,
    'projection-rebuild',
  );
  let completed = 0;
  for (const job of jobs) {
    await runNovelRequest(job.novelId, 'projection-rebuild', async (signal) => {
    if (!(await runDatabaseWrite(db, (tx) => claimAuditJob(tx, job.id, now.toISOString())))) return;
    try {
      await rebuildNovelStoryProjection(job.novelId, { signal });
      await runDatabaseWrite(db, (tx) => completeAuditJob(tx, job.id, new Date().toISOString()));
      completed += 1;
    } catch (error) {
      const failedAt = new Date();
      await runDatabaseWrite(db, (tx) => failAuditJob(
        tx,
        job.id,
        failedAt.toISOString(),
        new Date(failedAt.getTime() + 30_000).toISOString(),
      ));
      throw error;
    }
    });
  }
  return { scanned: jobs.length, completed };
}
