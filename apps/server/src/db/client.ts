import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

export type Database = ReturnType<typeof createDb>['db'];

/**
 * One pool per process. Call close() on shutdown so the process can exit.
 * Nothing here creates tables: migrations live in src/db/migrations and run as a deploy step.
 */
export function createDb(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  const db = drizzle(pool, { schema });

  return {
    db,
    /**
     * Readiness probe. Reuses the process pool and swallows the driver error: the caller only
     * needs the boolean, and a driver error message can carry a host, a user or a password hint.
     */
    async ping(): Promise<boolean> {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
