import { fileURLToPath } from 'node:url';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

const config = { migrationsFolder: fileURLToPath(new URL('./db/migrations/', import.meta.url)) };
type Applied = { hash: string; created_at: string };

// Drizzle decides what to run from the newest timestamp. A matching tip alone
// would hide a missing intermediate migration or an edited historical file.
export function verifyHistory(files: MigrationMeta[], applied: Applied[]) {
  if (!files.length || files.some((file, i) => i > 0 && file.folderMillis <= files[i - 1]!.folderMillis)) {
    throw new Error('Invalid release migration order');
  }
  for (const [i, row] of applied.entries()) {
    const expected = files[i];
    if (!expected || row.hash !== expected.hash || String(expected.folderMillis) !== row.created_at) {
      throw new Error('Migration history differs from release');
    }
  }
}

export async function runRelease(url: string): Promise<number> {
  const files = readMigrationFiles(config);
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    // Session lock spans both the preflight and Drizzle's transaction.
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtext('regency.migrate')) AS acquired");
    if (!lock.rows[0].acquired) throw new Error('Migration already running');
    const { rows: [schema] } = await client.query(`
      SELECT to_regclass('drizzle.__drizzle_migrations') AS ledger,
             to_regclass('public.revocations') AS revocations`);
    const applied = schema.ledger
      ? (await client.query<Applied>('SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id')).rows
      : [];
    verifyHistory(files, applied);
    if (applied.length >= 12 && !schema.revocations) {
      throw new Error('Migration 0011 recorded but revocations is absent');
    }
    const pending = files.length - applied.length;
    if (pending) await migrate(drizzle(client), config);
    return pending;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  try {
    if (!process.env.DATABASE_URL) throw new Error('Missing database URL');
    console.log(`Applied ${await runRelease(process.env.DATABASE_URL)} migrations`);
  } catch {
    // Driver errors can include connection details and SQL.
    console.error('Release migration failed. Check connectivity, release files and database history.');
    process.exitCode = 1;
  }
}
