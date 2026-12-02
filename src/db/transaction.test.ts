import { beforeEach, describe, expect, it } from 'vitest';
import type { SQLiteDatabase } from 'expo-sqlite';

import { runDatabaseWrite, waitForDatabaseWrites } from './transaction';

type FakeOptions = { busyFailures?: number };
function fakeDatabase(options: FakeOptions = {}) {
  let busyFailures = options.busyFailures ?? 0;
  const events: string[] = [];
  const db = {
    events,
    withExclusiveTransactionAsync: async (task: (tx: SQLiteDatabase) => Promise<void>) => {
      events.push('begin');
      if (busyFailures > 0) {
        busyFailures -= 1;
        throw new Error('database is locked');
      }
      await task(db as unknown as SQLiteDatabase);
      events.push('commit');
    },
  } as unknown as SQLiteDatabase & { events: string[] };
  return db;
}

describe('database write queue', () => {
  beforeEach(async () => { await waitForDatabaseWrites(); });

  it('serializes writes from different callers', async () => {
    const db = fakeDatabase();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const first = runDatabaseWrite(db, async () => { db.events.push('first'); await hold; });
    const second = runDatabaseWrite(db, async () => { db.events.push('second'); });
    await Promise.resolve();
    expect(db.events).toEqual(['begin', 'first']);
    release();
    await Promise.all([first, second]);
    expect(db.events).toEqual(['begin', 'first', 'commit', 'begin', 'second', 'commit']);
  });

  it('keeps a busy retry in front of the next queued caller', async () => {
    const db = fakeDatabase({ busyFailures: 1 });
    const first = runDatabaseWrite(db, async () => { db.events.push('first'); });
    const second = runDatabaseWrite(db, async () => { db.events.push('second'); });
    await Promise.all([first, second]);
    expect(db.events).toEqual(['begin', 'begin', 'first', 'commit', 'begin', 'second', 'commit']);
  });

  it('continues the queue after a non-busy failure', async () => {
    const db = fakeDatabase();
    const first = runDatabaseWrite(db, async () => { throw new Error('constraint failed'); });
    const second = runDatabaseWrite(db, async () => { db.events.push('second'); });
    await expect(first).rejects.toThrow('constraint failed');
    await expect(second).resolves.toBeUndefined();
    expect(db.events).toEqual(['begin', 'begin', 'second', 'commit']);
  });

  it('waits for submitted writes without resolving while one is still pending', async () => {
    const db = fakeDatabase();
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const first = runDatabaseWrite(db, async () => { db.events.push('first'); await hold; });
    const second = runDatabaseWrite(db, async () => { db.events.push('second'); });
    let settled = false;
    const drain = waitForDatabaseWrites().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await Promise.all([first, second]);
    await drain;
    expect(settled).toBe(true);
    expect(db.events.filter((event) => event === 'commit')).toHaveLength(2);
  });
});
