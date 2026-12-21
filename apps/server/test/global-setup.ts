import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { configuredUrl, testUrl } from './db-url.js';

/**
 * Creates and migrates the test database once per run, so a fresh clone and a CI runner both
 * work with no manual step.
 */
export default async function setup(): Promise<void> {
  const target = new URL(testUrl());
  const name = target.pathname.replace(/^\//, '');

  const admin = new URL(configuredUrl());
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const existing = await client.query('select 1 from pg_database where datname = $1', [name]);
    if (existing.rowCount === 0) {
      await client.query(`create database "${name}"`);
    }
  } finally {
    await client.end();
  }

  const pool = new Pool({ connectionString: target.toString() });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL('../src/db/migrations', import.meta.url)),
    });
  } finally {
    await pool.end();
  }
}
