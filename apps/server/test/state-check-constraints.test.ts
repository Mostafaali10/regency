import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { NodePgDriver } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testUrl } from './db-url.js';

const target = new URL(testUrl());
if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || !target.pathname.endsWith('_test')) {
  throw new Error('State rehearsals require a local test database');
}

// Independent of the schema so an accidental change to the allowed values fails here.
const states = {
  'accounts.status': ['active', 'suspended'],
  'accounts.admission': ['admitted', 'waiting'],
  'waitlist_entries.status': ['waiting', 'admitted'],
  'devices.status': ['pending', 'active', 'revoked'],
  'pairing_requests.status': ['pending', 'confirmed'],
  'tool_calls.decision': ['requested', 'not_required', 'approved', 'denied'],
  'tool_calls.outcome': ['running', 'ok', 'failed', 'unknown'],
  'approvals.decision': ['approved', 'denied', 'expired', 'auto'],
} as const;
type Field = keyof typeof states;
const fields = Object.keys(states) as Field[];
const nullable = new Set<Field>(['tool_calls.decision', 'tool_calls.outcome', 'approvals.decision']);
const constraint = (field: Field) => 'ck_' + field.replace('.', '_');

// One linked set of rows. Sharing a UUID across tables keeps every update scoped to this fixture.
const id = randomUUID();
async function seed(db: Client) {
  await db.query(`INSERT INTO accounts(id,email,email_hash,name) VALUES ($1,'fixture',$2,'State test')`, [id, id]);
  await db.query(`INSERT INTO waitlist_entries(id,email_hash,email_encrypted,account_id)
    VALUES ($1,$2,'fixture',$1)`, [id, id]);
  await db.query(`INSERT INTO devices(id,account_id,name,public_key) VALUES ($1,$1,'PC','key')`, [id]);
  await db.query(`INSERT INTO pairing_requests(id,device_id,account_id,public_key,expires_at)
    VALUES ($1,$1,$1,'key',now() + interval '10 minutes')`, [id]);
  await db.query(`INSERT INTO tool_calls(id,account_id,device_id,tool) VALUES ($1,$1,$1,'fs_write')`, [id]);
  await db.query(`INSERT INTO approvals(id,tool_call_id,account_id,device_id,expires_at)
    VALUES ($1,$1,$1,$1,now() + interval '1 minute')`, [id]);
}

function write(db: Client, field: Field, value: string | null) {
  const [table, column] = field.split('.');
  return db.query(`UPDATE ${table} SET ${column}=$1 WHERE id=$2 RETURNING ${column} AS value`, [value, id]);
}

describe('R04b PostgreSQL states', () => {
  const db = new Client({ connectionString: target.href });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });
  beforeEach(async () => {
    await db.query('BEGIN');
    await seed(db);
  });
  afterEach(async () => { await db.query('ROLLBACK'); });

  async function accept(field: Field, value: string | null) {
    expect((await write(db, field, value)).rows).toEqual([{ value }]);
  }

  for (const field of fields) {
    for (const value of states[field]) {
      it(`accepts ${field} = ${value}`, async () => accept(field, value));
    }
    it(`rejects a typo in ${field} with its own CHECK`, async () => {
      await expect(write(db, field, states[field][0] + 'x')).rejects.toMatchObject({
        code: '23514', constraint: constraint(field),
      });
    });
    it(`preserves NULL policy for ${field}`, async () => {
      if (nullable.has(field)) await accept(field, null);
      else await expect(write(db, field, null)).rejects.toMatchObject({ code: '23502', column: field.split('.')[1] });
    });
  }

  it('admits a waiting account and closes its waitlist entry', async () => {
    await accept('accounts.admission', 'waiting');
    await accept('waitlist_entries.status', 'waiting');
    await accept('accounts.admission', 'admitted');
    await accept('waitlist_entries.status', 'admitted');
  });

  it('activates and then revokes a pending device', async () => {
    for (const status of states['devices.status']) await accept('devices.status', status);
  });

  it('confirms a pending pairing request', async () => {
    await accept('pairing_requests.status', 'pending');
    await accept('pairing_requests.status', 'confirmed');
  });

  it('keeps running calls and all terminal outcomes, including a lost reply', async () => {
    for (const [outcome, decision] of [['ok', 'approved'], ['failed', 'denied'], ['unknown', 'requested']] as const) {
      await accept('tool_calls.decision', 'requested');
      await accept('tool_calls.outcome', 'running');
      await accept('tool_calls.decision', decision);
      await accept('tool_calls.outcome', outcome);
    }
  });

  it('accepts every device answer after a pending approval', async () => {
    for (const value of states['approvals.decision']) {
      await accept('approvals.decision', null);
      await accept('approvals.decision', value);
    }
  });
});

const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../src/db/migrations/', import.meta.url)),
});

async function migrate(db: Client, count = migrations.length) {
  const dialect = new PgDialect();
  const session = new NodePgDriver(db, dialect).createSession(undefined);
  await dialect.migrate(migrations.slice(0, count), session, {});
}

async function scratch(check: (db: Client) => Promise<void>) {
  const admin = new Client({ connectionString: target.href });
  const name = 'states_' + randomUUID().replaceAll('-', '') + '_test';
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

async function snapshot(db: Client) {
  const tables = new Set(fields.map(field => field.split('.')[0]));
  const rows = [];
  for (const table of tables) rows.push((await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
  const journal = (await db.query('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
  const checks = (await db.query(`SELECT conname, convalidated FROM pg_constraint
    WHERE connamespace='public'::regnamespace AND contype='c' AND conname = ANY($1) ORDER BY conname`,
    [fields.map(constraint)])).rows;
  return { rows, journal, checks };
}

it('R04b upgrades 0015 with all old values and NULLs intact', async () => {
  await scratch(async db => {
    await migrate(db, 16);
    await seed(db);
    await write(db, 'accounts.status', 'suspended');
    await write(db, 'tool_calls.outcome', 'running');
    const before = await snapshot(db);
    expect(before.journal).toHaveLength(16);
    await migrate(db, 17);
    const after = await snapshot(db);
    expect(after.rows).toEqual(before.rows);
    expect(after.journal).toHaveLength(17);
    expect(after.checks).toEqual(fields.map(constraint).sort().map(conname => ({ conname, convalidated: true })));
  });
}, 30000);

it('R04b stops on any unknown legacy state without changing rows, checks or journal', async () => {
  await scratch(async db => {
    await migrate(db, 16);
    await seed(db);
    for (const field of fields) {
      await write(db, field, 'unrecognized_fixture');
      const before = await snapshot(db);
      await expect(migrate(db, 17)).rejects.toMatchObject({
        cause: { code: '23514', message: 'Unknown state in ' + field },
      });
      expect(await snapshot(db)).toEqual(before);
      // Restore the synthetic fixture for the next independent failure.
      await write(db, field, nullable.has(field) ? null : states[field][0]);
    }
  });
}, 30000);

it('R04b installs eight checks from empty and reruns without changes', async () => {
  await scratch(async db => {
    await migrate(db);
    await seed(db);
    const before = await snapshot(db);
    expect(before.checks).toHaveLength(8);
    expect(before.journal).toHaveLength(migrations.length);
    await migrate(db);
    expect(await snapshot(db)).toEqual(before);
  });
}, 30000);
