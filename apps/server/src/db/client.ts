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
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
