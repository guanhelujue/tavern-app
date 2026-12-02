import type { SQLiteDatabase } from 'expo-sqlite';

/** Always use the transaction handle so unrelated async writes cannot join it. */
export async function inDatabaseTransaction<T>(
  db: SQLiteDatabase,
  task: (transaction: SQLiteDatabase) => Promise<T>,
): Promise<T> {
  let result!: T;
  if (typeof db.withExclusiveTransactionAsync === 'function') {
    await db.withExclusiveTransactionAsync(async (transaction) => { result = await task(transaction); });
  } else {
    await db.withTransactionAsync(async () => { result = await task(db); });
  }
  return result;
}

// SQLite has one writer. Keep the queue at the database boundary so writes
// for different novels cannot open overlapping exclusive transactions.
let databaseWriteTail: Promise<void> = Promise.resolve();

export function runDatabaseWrite<T>(
  db: SQLiteDatabase,
  task: (transaction: SQLiteDatabase) => Promise<T>,
): Promise<T> {
  const run = databaseWriteTail.then(async () => {
    for (let attempt = 0; ; attempt++) {
      try { return await inDatabaseTransaction(db, task); }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= 4 || !/database is locked|SQLITE_BUSY/i.test(message)) throw error;
        // Retry the rolled-back transaction while retaining our place in the queue.
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      }
    }
  });
  databaseWriteTail = run.then(() => undefined, () => undefined);
  return run;
}

/** Resolves after writes already submitted to the global queue have settled. */
export function waitForDatabaseWrites(): Promise<void> {
  return databaseWriteTail;
}
