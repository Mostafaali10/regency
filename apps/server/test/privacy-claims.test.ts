/**
 * R28: the privacy page is a claim about the schema, so it is checked against the schema.
 *
 * apps/web/app/privacy/page.tsx says what is kept and what is never kept. Each sentence there is
 * something this database can be asked about directly, which is the only version of that page
 * worth publishing: a promise that no test reads is a promise that drifts with the next column.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'privacy-claims-secret-000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  AGENT_BASE_URL: 'ws://localhost:3001',
});

const database = createDb(process.env.DATABASE_URL ?? config.databaseUrl);

afterAll(async () => {
  await database.close();
});

async function columns(table: string): Promise<string[]> {
  const result = await database.db.execute<{ column_name: string }>(sql`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = ${table}
    order by ordinal_position
  `);
  return result.rows.map(row => row.column_name);
}

describe('R28 the privacy page against the schema', () => {
  it('records the shape of a call and never its values', async () => {
    const names = await columns('tool_calls');
    expect(names).toContain('args_shape');
    expect(names).toContain('args_hash');
    for (const forbidden of ['args', 'arguments', 'body', 'payload', 'content', 'output', 'stdout']) {
      expect(names).not.toContain(forbidden);
    }
  });

  it('keeps the account address encrypted beside a lookup hash', async () => {
    const names = await columns('accounts');
    expect(names).toContain('email');
    expect(names).toContain('email_hash');
  });

  it('keeps a hash of a session token and never the token', async () => {
    const names = await columns('sessions');
    expect(names).toContain('token_hash');
    expect(names).not.toContain('token');
  });

  it('allows only the D31 checkpoint content column and advisory lock identifiers', async () => {
    const result = await database.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public'
        and column_name in ('content', 'body', 'stdout', 'stderr', 'output', 'payload', 'file_content')
      order by table_name, column_name
    `);
    expect(result.rows).toEqual([{ table_name: 'task_checkpoints', column_name: 'content' }]);
    expect(await columns('task_checkpoints')).toEqual(['account_id', 'task_id', 'revision', 'content']);
    expect(await columns('device_locks')).toEqual(['account_id', 'device_id', 'task_id']);
  });

  
});
