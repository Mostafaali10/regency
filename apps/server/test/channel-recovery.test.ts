/**
 * R14: the channel across a network drop, a reconnect, and a revoke that lands while the machine is
 * away.
 *
 * Three promises are kept here, and each one is a way to run the same work twice on someone's
 * computer if it breaks: a dropped socket fails what it was carrying instead of leaving it to be
 * answered later, a second connection replaces the first instead of running beside it as a shadow,
 * and a device whose grant was revoked while it was offline is refused when it comes back, with
 * nothing of the old call replayed onto it.
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@regency/protocol';
import { createDb } from '../src/db/client.js';
import { authenticator } from './authenticator.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { attachAgentChannel, type AgentChannel } from '../src/ws/channel.js';

const EMAIL = 'channel-recovery@example.test';
const DEVICE_ID = randomUUID();

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'test-session-secret-000000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);

const log = {
  child: () => log,
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  trace: () => {},
  fatal: () => {},
} as unknown as Parameters<typeof attachAgentChannel>[1]['log'];

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

const keyPair = generateKeyPairSync('ed25519');
const privateKeyPem = keyPair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const publicKeyRaw = keyPair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);

let accountId = '';
let server: ReturnType<typeof createServer>;
let channel: AgentChannel;
let port = 0;
const open: WebSocket[] = [];

type Envelope = { type: string; id: string; payload: Record<string, unknown> };
type Connection = {
  ws: WebSocket;
  received: Envelope[];
  closed: Promise<{ code: number; reason: string }>;
};

/** A socket that authenticates with this device's key, and records what the server sends it. */
function connect(): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
    open.push(ws);
    const received: Envelope[] = [];
    let closedResolve: (value: { code: number; reason: string }) => void = () => {};
    const closed = new Promise<{ code: number; reason: string }>((done) => {
      closedResolve = done;
    });
    ws.on('close', (code, reason) => closedResolve({ code, reason: reason.toString() }));
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as Envelope;
      if (message.type === 'challenge') {
        const signature = sign(null, Buffer.from(message.payload.nonce as string, 'utf8'), privateKeyPem).toString('base64');
        ws.send(JSON.stringify({
          v: PROTOCOL_VERSION,
          id: randomUUID(),
          type: 'auth',
          ts: new Date().toISOString(),
          nonce: randomBytes(16).toString('base64url'),
          payload: { device_id: DEVICE_ID, signature },
        }));
        return;
      }
      received.push(message);
      if (message.type === 'auth_ok') resolve({ ws, received, closed });
    });
  });
}

/** A socket that is expected to be refused, so it never resolves on auth_ok. */
function connectExpectingRefusal(): { closed: Promise<{ code: number; reason: string }> } {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
  open.push(ws);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString()) as Envelope;
    if (message.type === 'challenge') {
      const signature = sign(null, Buffer.from(message.payload.nonce as string, 'utf8'), privateKeyPem).toString('base64');
      ws.send(JSON.stringify({
        v: PROTOCOL_VERSION,
        id: randomUUID(),
        type: 'auth',
        ts: new Date().toISOString(),
        nonce: randomBytes(16).toString('base64url'),
        payload: { device_id: DEVICE_ID, signature },
      }));
    }
  });
  return { closed };
}

function ask() {
  return channel.request(DEVICE_ID, {
    accountId,
    tool: 'fs_read',
    args: { path: 'C:\\notes.txt' },
    actionId: randomUUID(),
    scopes: ['devices.read'],
  });
}

// Wait for the event itself, not for a guessed duration: poll until the request envelope has
// actually arrived, and fail with a clear timeout if it never does.
async function waitForRequests(connection: Connection, count: number) {
  await expect
    .poll(() => connection.received.filter((message) => message.type === 'request').length, {
      timeout: 5000,
      interval: 5,
    })
    .toBe(count);
}

beforeEach(async () => {
  resetAllRateLimiters();
  // A revoked device stays revoked in the database, so each test starts from an active grant.
  await database.db
    .update(devices)
    .set({ status: 'active', revokedAt: null })
    .where(eq(devices.id, DEVICE_ID));
  // The grant row too: one test deletes it under an open channel.
  if (accountId) {
    await database.db
      .insert(deviceAccounts)
      .values({ accountId, deviceId: DEVICE_ID, scope: ['devices.read'] })
      .onConflictDoNothing();
  }
});

beforeAll(async () => {
  await database.db.insert(invitedEmails).values({ emailHash: emailHash(EMAIL) }).onConflictDoNothing();

  const inserted = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-channel-recovery-user',
      email: 'not-read-here',
      emailHash: emailHash(EMAIL),
      name: 'Channel Recovery Test',
      status: 'active',
    })
    .onConflictDoNothing()
    .returning({ id: accounts.id });

  accountId =
    inserted[0]?.id ??
    (
      await database.db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.emailHash, emailHash(EMAIL)))
    )[0]!.id;

  await database.db
    .insert(devices)
    .values({
      id: DEVICE_ID,
      accountId,
      name: 'Recovery PC',
      publicKey: publicKeyRaw,
      keyAlg: 'ed25519',
      status: 'active',
    })
    .onConflictDoNothing();

  await authenticator().enrol(database.db, accountId);
  await database.db.insert(deviceAccounts).values({ accountId, deviceId: DEVICE_ID, scope: ['devices.read'] });

  server = createServer();
  channel = attachAgentChannel(server, { log, database: database.db });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const ws of open) ws.close();
  channel?.close();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(EMAIL)));
  await database.close();
});

describe('R14 the channel across a drop and a reconnect', () => {
  it('fails the call it was carrying when the network goes, and asks no socket afterwards', async () => {
    const first = await connect();
    const pending = ask();
    await waitForRequests(first, 1);

    // A network loss, not a goodbye: the socket dies without the protocol being spoken.
    first.ws.terminate();

    await expect(pending).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
    await expect(ask()).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
  });

  it('replaces a second connection instead of running two channels for one device', async () => {
    const first = await connect();
    const second = await connect();

    await expect(first.closed).resolves.toMatchObject({ code: 4409 });

    const pending = ask();
    await waitForRequests(second, 1);
    expect(first.received.filter((message) => message.type === 'request')).toHaveLength(0);

    second.ws.terminate();
    await expect(pending).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
  });

  it('works again after a reconnect, and does not replay the call that failed', async () => {
    const first = await connect();
    const failed = ask();
    await waitForRequests(first, 1);
    const failedId = first.received.find((message) => message.type === 'request')!.id;

    first.ws.terminate();
    await expect(failed).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });

    const second = await connect();
    const again = ask();
    await waitForRequests(second, 1);

    const replayed = second.received.filter((message) => message.type === 'request');
    expect(replayed).toHaveLength(1);
    // The new call is a new envelope: the id that failed is never sent to the reconnected machine.
    expect(replayed[0]!.id).not.toBe(failedId);
    expect(second.received.some((message) => message.id === failedId)).toBe(false);

    second.ws.terminate();
    await expect(again).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
  });

  it('refuses the reconnect when the grant was revoked while the machine was away', async () => {
    const first = await connect();
    const pending = ask();
    await waitForRequests(first, 1);
    first.ws.terminate();
    await expect(pending).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });

    await database.db
      .update(devices)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(eq(devices.id, DEVICE_ID));

    const refused = connectExpectingRefusal();
    await expect(refused.closed).resolves.toMatchObject({ code: 4401 });

    // Nothing of the call made before the revoke is waiting for the machine, and the machine
    // itself is not a channel any more.
    await expect(ask()).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
  });

  it('reports live presence across a late connect, a drop and a reconnect', async () => {
    // Late connect: approved in the database, but no socket yet, so not online.
    await expect.poll(() => channel.isConnected(DEVICE_ID), { timeout: 5000 }).toBe(false);
    const first = await connect();
    expect(channel.isConnected(DEVICE_ID)).toBe(true);

    first.ws.terminate();
    await expect.poll(() => channel.isConnected(DEVICE_ID), { timeout: 5000 }).toBe(false);

    const second = await connect();
    expect(channel.isConnected(DEVICE_ID)).toBe(true);
    second.ws.terminate();
    await expect.poll(() => channel.isConnected(DEVICE_ID), { timeout: 5000 }).toBe(false);
  });

  it('refuses a call on an already-open channel when the grant row is revoked', async () => {
    const connection = await connect();
    expect(channel.isConnected(DEVICE_ID)).toBe(true);

    // Revoke the grant itself, not the device status: the socket stays open, so only the
    // per-request grant recheck can stop the next call from reaching the machine.
    await database.db.delete(deviceAccounts).where(eq(deviceAccounts.deviceId, DEVICE_ID));

    await expect(ask()).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
    expect(connection.received.filter((message) => message.type === 'request')).toHaveLength(0);
    connection.ws.terminate();
  });
});
