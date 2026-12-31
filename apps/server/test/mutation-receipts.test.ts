/**
 * R16: one action id, one effect.
 *
 * The reservation is the whole promise: the id is claimed before anything is dispatched, so a
 * client that retries after a lost response gets the answer the first call earned instead of a
 * second execution on someone's machine. This proves the four answers a claim can get, and the
 * boundaries an id may not move across: account, client, device, tool, arguments.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { accounts, devices, mutationReceipts, toolCalls } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import {
  receiptFor,
  reserveMutation,
  saveReceipt,
  type MutationClaim,
} from '../src/mcp/receipts.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'mutation-receipts-secret-0000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);

let accountId = '';
let otherAccountId = '';
let deviceId = '';
let otherDeviceId = '';
const actionIds: string[] = [];
const createdDevices: string[] = [];
const createdAccounts: string[] = [];

async function addAccount(name: string): Promise<string> {
  const [row] = await database.db
    .insert(accounts)
    .values({
      googleSub: `google-${name}-${randomUUID()}`,
      email: 'not-read-here',
      emailHash: randomUUID().replace(/-/g, ''),
      name,
      status: 'active',
    })
    .returning({ id: accounts.id });
  createdAccounts.push(row!.id);
  return row!.id;
}

async function addDevice(account: string, name: string): Promise<string> {
  const id = randomUUID();
  await database.db.insert(devices).values({
    id,
    accountId: account,
    name,
    publicKey: randomBytes(32),
    keyAlg: 'ed25519',
    status: 'active',
  });
  createdDevices.push(id);
  return id;
}

/** A claim with everything an id is bound to, so a test can move exactly one of them. */
function claim(overrides: Partial<MutationClaim> = {}): MutationClaim {
  const actionId = overrides.actionId ?? randomUUID();
  if (!overrides.actionId) actionIds.push(actionId);
  return {
    actionId,
    accountId,
    clientId: 'client-one',
    deviceId,
    tool: 'fs_write',
    argsHash: Buffer.from('args-hash-one'),
    ...overrides,
  };
}

// Clean only this suite's own journal rows. The database is shared with other suites running
// in parallel; a full-table delete here would erase their receipts and calls mid-test.
async function cleanOwnJournal() {
  if (createdAccounts.length === 0) return;
  await database.db.delete(mutationReceipts).where(inArray(mutationReceipts.accountId, createdAccounts));
  await database.db.delete(toolCalls).where(inArray(toolCalls.accountId, createdAccounts));
}

beforeEach(cleanOwnJournal);

afterAll(async () => {
  await cleanOwnJournal();
  for (const id of createdDevices) {
    await database.db.delete(devices).where(eq(devices.id, id));
  }
  for (const id of createdAccounts) {
    await database.db.delete(accounts).where(eq(accounts.id, id));
  }
  await database.close();
});

describe('R16 one action id, one effect', () => {
  it('reserves one tool call when identical claims arrive concurrently', async () => {
    accountId ||= await addAccount('Receipts One');
    deviceId ||= await addDevice(accountId, 'Receipts PC');
    const same = claim();
    const results = await Promise.all([
      reserveMutation(database.db, same, { path: 'string' }),
      reserveMutation(database.db, same, { path: 'string' }),
    ]);
    const calls = await database.db.select({ id: toolCalls.id }).from(toolCalls).where(eq(toolCalls.accountId, accountId));
    expect(calls).toHaveLength(1);
    expect(results.filter(r => r.kind === 'new')).toEqual([{ kind: 'new', toolCallId: calls[0]!.id }]);
    expect(results.filter(r => r.kind === 'repeat' || r.kind === 'unknown')).toHaveLength(1);
  });

  it('lets the first claim run and answers a retry with the receipt it earned', async () => {
    accountId ||= await addAccount('Receipts One');
    deviceId ||= await addDevice(accountId, 'Receipts PC');

    const first = claim();
    expect((await reserveMutation(database.db, first, { path: 'string' })).kind).toBe('new');
    await saveReceipt(database.db, first, receiptFor(first.actionId, 'ok'));

    // The same call again: the machine is not asked twice, and the answer is the first one.
    const retry = await reserveMutation(database.db, first, { path: 'string' });
    expect(retry.kind).toBe('repeat');

    const rows = await database.db.select({ id: toolCalls.id }).from(toolCalls).where(eq(toolCalls.accountId, accountId));
    expect(rows).toHaveLength(1);
  });

  it('refuses the same id for different arguments', async () => {
    accountId ||= await addAccount('Receipts Two');
    deviceId ||= await addDevice(accountId, 'Receipts PC 2');

    const first = claim();
    expect((await reserveMutation(database.db, first, { path: 'string' })).kind).toBe('new');
    const changed = { ...first, argsHash: Buffer.from('args-hash-two') };

    expect((await reserveMutation(database.db, changed, { path: 'string' })).kind).toBe('conflict');
  });

  it('refuses the same id for a different tool, client or device', async () => {
    accountId ||= await addAccount('Receipts Three');
    deviceId ||= await addDevice(accountId, 'Receipts PC 3');
    otherDeviceId ||= await addDevice(accountId, 'Receipts PC 3b');

    const first = claim();
    expect((await reserveMutation(database.db, first, { path: 'string' })).kind).toBe('new');

    for (const moved of [
      { ...first, tool: 'fs_delete' },
      { ...first, clientId: 'client-two' },
      { ...first, deviceId: otherDeviceId },
    ]) {
      expect((await reserveMutation(database.db, moved, { path: 'string' })).kind).toBe('conflict');
    }
  });

  it('refuses an id another account already claimed, and discloses nothing of it', async () => {
    accountId ||= await addAccount('Receipts Four');
    otherAccountId ||= await addAccount('Receipts Four B');
    deviceId ||= await addDevice(accountId, 'Receipts PC 4');
    const otherDevice = await addDevice(otherAccountId, 'Receipts PC 4b');

    const first = claim();
    expect((await reserveMutation(database.db, first, { path: 'string' })).kind).toBe('new');
    await saveReceipt(database.db, first, receiptFor(first.actionId, 'ok'));

    // The journal is keyed by the id alone, so an id is never two actions. The second account is
    // refused, and the answer carries no receipt: one account's outcome is not the other's to read.
    const elsewhere = { ...first, accountId: otherAccountId, deviceId: otherDevice };
    const answer = await reserveMutation(database.db, elsewhere, { path: 'string' });
    expect(answer.kind).toBe('conflict');
    expect(answer).not.toHaveProperty('receipt');
  });

  it('treats an id whose first attempt never reported back as unknown, and never runs it again', async () => {
    accountId ||= await addAccount('Receipts Five');
    deviceId ||= await addDevice(accountId, 'Receipts PC 5');

    const first = claim();
    expect((await reserveMutation(database.db, first, { path: 'string' })).kind).toBe('new');

    // No receipt was written: the response was lost on the way back.
    const retry = await reserveMutation(database.db, first, { path: 'string' });
    expect(retry.kind).toBe('unknown');
    expect(retry.kind === 'unknown' ? retry : null).not.toHaveProperty('toolCallId');
  });

  it('stores the outcome, not the tool output', async () => {
    accountId ||= await addAccount('Receipts Six');
    deviceId ||= await addDevice(accountId, 'Receipts PC 6');

    const first = claim();
    await reserveMutation(database.db, first, { path: 'string' });
    await saveReceipt(database.db, first, receiptFor(first.actionId, 'ok'));

    const retry = await reserveMutation(database.db, first, { path: 'string' });
    expect(retry.kind).toBe('repeat');
    const stored = (retry as { receipt: { content: { text: string }[] } }).receipt;
    const body = JSON.parse(stored.content[0]!.text) as Record<string, unknown>;

    expect(Object.keys(body).sort()).toEqual(['action_id', 'outcome']);
    expect(body.action_id).toBe(first.actionId);
    expect(body.outcome).toBe('ok');
  });

  it('keeps the first answer when a second one arrives', async () => {
    accountId ||= await addAccount('Receipts Seven');
    deviceId ||= await addDevice(accountId, 'Receipts PC 7');

    const first = claim();
    await reserveMutation(database.db, first, { path: 'string' });
    await saveReceipt(database.db, first, receiptFor(first.actionId, 'ok'));

    await expect(
      saveReceipt(database.db, first, receiptFor(first.actionId, 'failed', 'E_TIMEOUT')),
    ).rejects.toThrow('Action receipt unavailable');

    const [stored] = await database.db
      .select({ receipt: mutationReceipts.receipt })
      .from(mutationReceipts)
      .where(eq(mutationReceipts.actionId, first.actionId));
    const kept = stored!.receipt as { content: { text: string }[] };
    expect(JSON.parse(kept.content[0]!.text)).toMatchObject({ action_id: first.actionId, outcome: 'ok' });
  });

  it('refuses an id that an older call already used as its idempotency key', async () => {
    accountId ||= await addAccount('Receipts Eight');
    deviceId ||= await addDevice(accountId, 'Receipts PC 8');

    const first = claim();
    await database.db.insert(toolCalls).values({
      accountId,
      deviceId,
      tool: 'fs_write',
      argsHash: Buffer.from('legacy'),
      outcome: 'unknown',
      decision: 'requested',
      idempotencyKey: first.actionId,
    });

    expect((await reserveMutation(database.db, first, { path: 'string' })).kind).toBe('conflict');
  });
});
