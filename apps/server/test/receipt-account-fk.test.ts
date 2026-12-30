import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { NodePgDriver } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testUrl } from './db-url.js';

const target = new URL(testUrl());
if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || !target.pathname.endsWith('_test')) {
  throw new Error('Receipt rehearsals require a local test database');
}

async function account(db: Client): Promise<string> {
  const id = randomUUID();
  await db.query('INSERT INTO accounts(id,email,email_hash,name) VALUES ($1,$2,$3,$4)',
    [id, 'fixture', randomUUID(), 'Receipt test']);
  return id;
}

function insertReceipt(db: Client, owner: string) {
  return db.query(`INSERT INTO mutation_receipts(action_id,account_id,client_id,device_id,tool,args_hash)
    VALUES ($1,$2,'test',gen_random_uuid(),'fs_write',$3) RETURNING *`,
    [randomUUID(), owner, Buffer.alloc(32)]);
}

describe('receipt ownership', () => {
  let db: Client;
  beforeEach(async () => {
    db = new Client({ connectionString: target.href });
    await db.connect();
    await db.query('BEGIN');
  });
  afterEach(async () => {
    await db.query('ROLLBACK');
    await db.end();
  });

  it('R04a-01 accepts an existing account without requiring a device row', async () => {
    const owner = await account(db);
    expect((await insertReceipt(db, owner)).rows[0].account_id).toBe(owner);
  });

  it('R04a-02 rejects an insert for an absent account', async () => {
    await expect(insertReceipt(db, randomUUID())).rejects.toMatchObject({ code: '23503' });
  });

  it('R04a-03 rejects reassignment to an absent account', async () => {
    const { rows } = await insertReceipt(db, await account(db));
    await expect(db.query('UPDATE mutation_receipts SET account_id=$1 WHERE action_id=$2',
      [randomUUID(), rows[0].action_id])).rejects.toMatchObject({ code: '23503' });
  });

  it('R04a-04 refuses account deletion and preserves the receipt', async () => {
    const owner = await account(db);
    const { rows } = await insertReceipt(db, owner);
    await db.query('SAVEPOINT before_delete');
    await expect(db.query('DELETE FROM accounts WHERE id=$1', [owner])).rejects.toMatchObject({ code: '23503' });
    await db.query('ROLLBACK TO before_delete');
    expect((await db.query('SELECT * FROM mutation_receipts WHERE account_id=$1', [owner])).rows).toEqual(rows);
  });
});

const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../src/db/migrations/', import.meta.url)),
});

// Use the real migration SQL and let Drizzle alone record the applied prefix.
async function migrate(db: Client, count = migrations.length) {
  const dialect = new PgDialect();
  const session = new NodePgDriver(db, dialect).createSession(undefined);
  await dialect.migrate(migrations.slice(0, count), session, {});
}

async function scratch(check: (db: Client) => Promise<void>) {
  const admin = new Client({ connectionString: target.href });
  const name = 'receipt_' + randomUUID().replaceAll('-', '') + '_test';
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE ' + name);
    const db = new Client({ connectionString: new URL('/' + name, target).href });
    try {
      await db.connect();
      await check(db);
    } finally {
      await db.end();
      await admin.query('DROP DATABASE ' + name);
    }
  } finally {
    await admin.end();
  }
}

async function journal(db: Client) {
  return (await db.query('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
}

it('R04a-10 upgrades 0014 without changing existing receipts', async () => {
  await scratch(async db => {
    await migrate(db, 15);
    expect(await journal(db)).toHaveLength(15);
    const { rows } = await insertReceipt(db, await account(db));
    await migrate(db, 16);
    expect((await db.query('SELECT * FROM mutation_receipts')).rows).toEqual(rows);
    expect((await db.query(`SELECT confdeltype, convalidated FROM pg_constraint
      WHERE conrelid='mutation_receipts'::regclass AND confrelid='accounts'::regclass`)).rows)
      .toEqual([{ confdeltype: 'r', convalidated: true }]);
  });
}, 30000);

it('R04a-11 stops on an orphan before changing either rows or journal', async () => {
  await scratch(async db => {
    await migrate(db, 15);
    await insertReceipt(db, await account(db));
    await insertReceipt(db, randomUUID());
    const before = await journal(db);
    const receipts = async () => (await db.query('SELECT * FROM mutation_receipts ORDER BY action_id')).rows;
    const rows = await receipts();
    await expect(migrate(db, 16)).rejects.toMatchObject({
      cause: { code: '23503', message: 'Unmatched mutation receipt account' },
    });
    expect(await receipts()).toEqual(rows);
    expect(await journal(db)).toEqual(before);
  });
}, 30000);

it('R04a-12 migrates from empty and a second run is a no-op', async () => {
  await scratch(async db => {
    await migrate(db);
    const before = await journal(db);
    expect(before).toHaveLength(migrations.length);
    await migrate(db);
    expect(await journal(db)).toEqual(before);
    await expect(insertReceipt(db, randomUUID())).rejects.toMatchObject({ code: '23503' });
  });
}, 30000);
