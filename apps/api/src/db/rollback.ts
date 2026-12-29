import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { loadEnv } from '../env.ts';
import { createDb } from './client.ts';

/** The journal timestamp of 0037, which is how drizzle records it as applied. */
const JOURNAL = new URL('./migrations/meta/_journal.json', import.meta.url);
const DOWN = new URL('./rollback/0037_native_companion.down.sql', import.meta.url);
const TAG = '0037_native_companion';

/**
 * Take the native companion migration back out, in one transaction, and
 * forget it in drizzle's journal table so a later boot would apply it again.
 * Refuses when a newer migration has been applied on top.
 *
 * The code that goes with it has to go first: a server started from a build
 * that still contains 0037 re-applies it on boot.
 */
export async function rollbackNative(connectionString: string): Promise<'rolled back' | 'not applied'> {
  const journal = JSON.parse(await readFile(JOURNAL, 'utf8')) as {
    entries: { tag: string; when: number }[];
  };
  const when = journal.entries.find((e) => e.tag === TAG)?.when;
  if (!when) throw new Error(`${TAG} is not in the migration journal`);
  const down = await readFile(DOWN, 'utf8');

  const { sql, close } = createDb(connectionString, { max: 1 });
  try {
    return await sql.begin(async (tx) => {
      const [latest] = await tx<{ created_at: string }[]>`
        select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1`;
      if (!latest || Number(latest.created_at) < when) return 'not applied' as const;
      if (Number(latest.created_at) > when) {
        throw new Error('A newer migration is applied on top of 0037; roll that back first.');
      }
      await tx.unsafe(down);
      await tx`delete from drizzle.__drizzle_migrations where created_at = ${when}`;
      return 'rolled back' as const;
    });
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await rollbackNative(loadEnv().DATABASE_URL));
}
