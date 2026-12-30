import { execFileSync, execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { NodePgDriver } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { testUrl } from './db-url.js';

const folder = fileURLToPath(new URL('../src/db/migrations/', import.meta.url));
const files = readMigrationFiles({ migrationsFolder: folder });
const history = files.map(m => ({ hash: m.hash, created_at: String(m.folderMillis) }));
const snapshot = process.env.REGENCY_SCHEMA_SNAPSHOT;

async function scratch(check: (db: Client, url: string) => Promise<void>) {
  const target = new URL(testUrl());
  if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || !target.pathname.endsWith('_test')) {
    throw new Error('Release rehearsal requires local PostgreSQL');
  }
  const admin = new Client({ connectionString: target.href });
  const name = 'release_' + randomUUID().replaceAll('-', '') + '_test';
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE ' + name);
    target.pathname = '/' + name;
    const db = new Client({ connectionString: target.href });
    try {
      await db.connect();
      await check(db, target.href);
    } finally {
      await db.end();
      await admin.query('DROP DATABASE ' + name);
    }
  } finally {
    await admin.end();
  }
}

async function journal(db: Client) {
  return (await db.query('SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
}

// Only Drizzle writes history. Apply the actual release prefix through 0013.
async function previous(db: Client) {
  const dialect = new PgDialect();
  const session = new NodePgDriver(db, dialect).createSession(undefined);
  await dialect.migrate(files.slice(0, 14), session, {});
  expect(await journal(db)).toEqual(history.slice(0, 14));
}

it('R02-01/04 empty PostgreSQL migrates once, then stays unchanged', async () => {
  await scratch(async (db, url) => {
    const { runRelease } = await import('../src/migrate.js');
    expect(await runRelease(url)).toBe(files.length);
    expect(files.length).toBeGreaterThanOrEqual(15);
    expect(await journal(db)).toEqual(history);
    expect((await db.query('SELECT * FROM waitlist_entries')).rowCount).toBe(0);
    expect(await runRelease(url)).toBe(0);
    expect(await journal(db)).toEqual(history);
  });
}, 30000);

it('R02-02 keeps accounts, device grants, sessions and audit data from 0013', async () => {
  await scratch(async (db, url) => {
    await previous(db);
    await db.query(`
      INSERT INTO accounts(email,email_hash,name) VALUES ('a@example.test','one','A'),('b@example.test','two','B');
      INSERT INTO devices(account_id,name,public_key) SELECT id,name,'test' FROM accounts;
      INSERT INTO device_accounts(device_id,account_id,scope) SELECT id,account_id,ARRAY['read'] FROM devices;
      INSERT INTO sessions(account_id,token_hash,expires_at) SELECT id,id::text::bytea,now() FROM accounts;
      INSERT INTO audit_events(account_id,actor,action,subject_type) SELECT id,'operator','test','account' FROM accounts;
      INSERT INTO revocations(account_id,subject_id,subject_type) SELECT account_id,id::text,'device' FROM devices;
    `);
    async function rows() {
      const result = [];
      for (const table of ['accounts', 'devices', 'device_accounts', 'sessions', 'audit_events', 'revocations']) {
        result.push((await db.query('SELECT * FROM ' + table + ' ORDER BY 1')).rows);
      }
      return result;
    }
    const before = await rows();
    const { runRelease } = await import('../src/migrate.js');
    expect(await runRelease(url)).toBe(files.length - 14);
    expect(await journal(db)).toEqual(history);
    const after = await rows();
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(after[0]).toMatchObject(before[0]!);
    const codes = after[0]!.map(row => row.invite_code);
    expect(new Set(codes).size).toBe(2);
    for (const code of codes) expect(code).toMatch(/^[a-f0-9]{10}$/);
    expect(await runRelease(url)).toBe(0);
    expect(await rows()).toEqual(after);
  });
}, 30000);

it('R02-05 a SQL failure rolls back the pending changes and ledger insert', async () => {
  await scratch(async (db, url) => {
    await previous(db);
    await db.query('CREATE TABLE waitlist_entries (fixture integer)');
    const { runRelease } = await import('../src/migrate.js');
    await expect(runRelease(url)).rejects.toMatchObject({ cause: { code: '42P07' } });
    expect(await journal(db)).toEqual(history.slice(0, 14));
    expect((await db.query("SELECT to_regclass('public.invite_redemptions') AS t")).rows[0].t).toBeNull();
    expect((await db.query('SELECT * FROM accounts')).fields.map(f => f.name)).not.toContain('invite_code');
  });
}, 30000);

it('R02-10/11 rejects hash drift, gaps and newer histories without rewriting the journal', async () => {
  const { verifyHistory } = await import('../src/migrate.js');
  expect(() => verifyHistory(files, [{ ...history[0]!, hash: 'different' }])).toThrow();
  expect(() => verifyHistory(files, history.filter((_, i) => i !== 6))).toThrow();
  expect(() => verifyHistory(files.slice(0, 14), history)).toThrow();
});

it('R02-13 refuses a restore whose 0011 table is absent', async () => {
  await scratch(async (db, url) => {
    const { runRelease } = await import('../src/migrate.js');
    await runRelease(url);
    await db.query('ALTER TABLE revocations SET SCHEMA drizzle');
    await expect(runRelease(url)).rejects.toThrow(/revocations/);
    expect(await journal(db)).toEqual(history);
  });
}, 30000);

if (snapshot) {
  it('R02-03 restores schema and original Drizzle export only, then matches A', async () => {
    const read = (file: string) => readFileSync(join(snapshot, file), 'utf8');
    const ledger = read('journal.tsv');
    const lines = ledger.trim().split(/\r?\n/);
    expect(lines.length).toBe(15);
    lines.forEach((line, i) => {
      const [id, hash, time] = line.split('|');
      expect(Number(id)).toBe(i + 1);
      expect({ hash, created_at: time }).toEqual(history[i]);
    });
    const tables = read('rowcounts.tsv').trim().split(/\r?\n/).map(row => {
      expect(row).toMatch(/^[a-z_]+\|\d+$/);
      return row.split('|')[0];
    }).sort();
    const { runRelease } = await import('../src/migrate.js');
    function pg(url: string, tool: string, args: string[], input?: string) {
      const u = new URL(url);
      return execFileSync(tool, args, { encoding: 'utf8', input, env: {
        ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGDATABASE: u.pathname.slice(1),
        PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
      } });
    }
    const schema = (url: string) => pg(url, 'pg_dump', ['--schema-only','--no-owner','--no-privileges'])
      .split(/\r?\n/).filter(l => !l.startsWith('\\') && !l.startsWith('--') && l.trim()).join('\n');
    let reference = '';
    await scratch(async (_db, url) => {
      await runRelease(url);
      reference = schema(url);
    });
    // Independent reference only on the rehearsal workstation, never on the VM.
    await scratch(async (db, url) => {
      execSync('pnpm --filter @regency/server db:migrate', {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        env: { ...process.env, DATABASE_URL: url, NODE_ENV: 'production' },
        stdio: 'pipe',
      });
      expect(await journal(db)).toEqual(history);
      expect(schema(url) === reference).toBe(true);
    });
    await scratch(async (db, url) => {
      const psql = ['-X', '-v', 'ON_ERROR_STOP=1'];
      pg(url, 'psql', psql, read('schema.sql'));
      pg(url, 'psql', [...psql, '-c', "\\copy drizzle.__drizzle_migrations(id,hash,created_at) FROM STDIN WITH (DELIMITER '|')"], ledger);
      expect(await journal(db)).toEqual(history.slice(0, 15));
      // COPY supplied explicit IDs, so the restored sequence still starts at 1.
      await db.query(`
        SELECT setval(pg_get_serial_sequence('drizzle.__drizzle_migrations', 'id'), max(id), true)
        FROM drizzle.__drizzle_migrations
      `);
      const actual = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'");
      expect(actual.rows.map(r => r.tablename).sort()).toEqual(tables);
      const before = schema(url);
      if (files.length === 15) expect(before === reference).toBe(true);
      expect(await runRelease(url)).toBe(files.length - 15);
      expect(await runRelease(url)).toBe(0);
      expect(await journal(db)).toEqual(history);
      const ids = await db.query('SELECT id FROM drizzle.__drizzle_migrations ORDER BY id');
      expect(ids.rows.map(row => row.id)).toEqual(history.map((_, i) => i + 1));
      expect(schema(url) === reference).toBe(true);
    });
  }, 120000);
}
