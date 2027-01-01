/**
 * The agent channel on its own: what it refuses, and to whom.
 *
 * The MCP suite proves the wire a client sees. This proves the rules the channel keeps for a
 * device, including the ones that exist only to stop one client from turning a person's machine
 * into a queue: a ceiling on open calls, and the refusal when there is no socket to ask at all.
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, ProtocolError } from '@regency/protocol';
import { createDb } from '../src/db/client.js';
import { authenticator } from './authenticator.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { attachAgentChannel, type AgentChannel } from '../src/ws/channel.js';

const EMAIL = 'channel@example.test';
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

/** Only the fields the channel touches. Nothing here logs to a file. */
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
let socket: WebSocket | null = null;

/**
 * A device that authenticates and then says nothing. Silence is the point: a request answered the
 * moment it arrives can never pile up, and the ceiling only exists for the ones that wait.
 */
function connectSilentDevice(port: number, version: 1 | 2 = PROTOCOL_VERSION): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as { type: string; payload: Record<string, unknown> };

      if (message.type === 'challenge') {
        const signature = sign(null, Buffer.from(message.payload.nonce as string, 'utf8'), privateKeyPem).toString('base64');
        ws.send(
          JSON.stringify({
            v: version,
            id: randomUUID(),
            type: 'auth',
            ts: new Date().toISOString(),
            nonce: randomBytes(16).toString('base64url'),
            payload: { device_id: DEVICE_ID, signature },
          }),
        );
        return;
      }

      if (message.type === 'auth_ok') {
        resolve(ws);
      }
    });
  });
}

function ask(tool = 'fs_read') {
  return channel.request(DEVICE_ID, {
    accountId,
    tool,
    args: { path: 'C:\\notes.txt' },
    actionId: randomUUID(),
    scopes: ['devices.read'],
  });
}

beforeEach(() => {
  resetAllRateLimiters();
});

beforeAll(async () => {
  await database.db.insert(invitedEmails).values({ emailHash: emailHash(EMAIL) }).onConflictDoNothing();

  const inserted = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-channel-user',
      email: 'not-read-here',
      emailHash: emailHash(EMAIL),
      name: 'Channel Test',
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
      name: 'Channel PC',
      publicKey: publicKeyRaw,
      keyAlg: 'ed25519',
      status: 'active',
    })
    .onConflictDoNothing();

  await authenticator().enrol(database.db, accountId);
  await database.db.insert(deviceAccounts).values({ accountId, deviceId: DEVICE_ID, scope: ['devices.read', 'devices.control'] });

  server = createServer();
  channel = attachAgentChannel(server, { log, database: database.db });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  socket?.close();
  channel?.close();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(EMAIL)));
  await database.close();
});

describe('the channel refuses what it cannot honestly answer', () => {
  it('refuses a call when the device holds no socket', async () => {
    const refused = await ask().catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ProtocolError);
    expect((refused as ProtocolError).code).toBe('E_DEVICE_OFFLINE');
  });

  it('relays a mutating result with no approval envelope on the wire', async () => {
    socket = await connectSilentDevice((server.address() as AddressInfo).port);
    const ws = socket;
    const seen: string[] = [];
    const send = (type: string, payload: object, id: string = randomUUID()) => ws.send(JSON.stringify({
      type, payload, id, v: PROTOCOL_VERSION, ts: new Date().toISOString(), nonce: randomBytes(16).toString('base64url'),
    }));
    ws.on('message', raw => seen.push((JSON.parse(raw.toString()) as { type: string }).type));
    expect(channel.capabilities?.(DEVICE_ID)).toHaveLength(7);
    send('hello', { host: 'test', os: 'Windows', arch: 'x64', agent_version: '3', capabilities: ['fs_move'] });
    await expect.poll(() => channel.capabilities?.(DEVICE_ID)).toEqual(['fs_move']);
    const actionId = randomUUID();
    ws.once('message', raw => {
      const { id } = JSON.parse(raw.toString());
      send('response', { ok: true, result: { moved: true }, elapsed_ms: 1 }, id);
    });
    await expect(channel.request(DEVICE_ID, {
      accountId, actionId, tool: 'fs_move', args: { path: 'a', destination: 'b' }, scopes: ['devices.control'],
    })).resolves.toMatchObject({ ok: true });
    expect(seen).not.toContain('approval_pending');
    expect(seen).not.toContain('approval_result');
    ws.close();
  });

  it('cancels only the pending action on the matching account and device', async () => {
    socket = await connectSilentDevice((server.address() as AddressInfo).port);
    const ws = socket;
    const actionId = randomUUID();
    const received = new Promise<void>(resolve => ws.once('message', () => resolve()));
    const call = channel.request(DEVICE_ID, { accountId, actionId, tool: 'fs_read', args: { path: 'a' }, scopes: ['devices.read'] });
    await received;
    expect(channel.cancelByActionId?.(DEVICE_ID, actionId, randomUUID())).toBe(false);
    expect(channel.cancelByActionId?.(randomUUID(), actionId, accountId)).toBe(false);
    expect(channel.cancelByActionId?.(DEVICE_ID, actionId, accountId)).toBe(true);
    await expect(call).rejects.toMatchObject({ code: 'E_CANCELLED' });
    expect(channel.cancelByActionId?.(DEVICE_ID, actionId, accountId)).toBe(false);
    ws.close();
  });

  it('accepts an approval_result from an older agent and ignores it', async () => {
    socket = await connectSilentDevice((server.address() as AddressInfo).port);
    const ws = socket;
    const send = (type: string, payload: object, id: string = randomUUID()) => ws.send(JSON.stringify({
      type, payload, id, v: PROTOCOL_VERSION, ts: new Date().toISOString(), nonce: randomBytes(16).toString('base64url'),
    }));
    send('hello', { host: 'test', os: 'Windows', arch: 'x64', agent_version: '2', capabilities: ['fs_move'] });
    await expect.poll(() => channel.capabilities?.(DEVICE_ID)).toEqual(['fs_move']);
    const actionId = randomUUID();
    ws.once('message', raw => {
      const { id } = JSON.parse(raw.toString());
      // An agent installed before D29 still prompts and reports its answer first. The frame is
      // dropped, the socket stays open, and the result behind it is relayed normally.
      send('approval_pending', { request_id: id, action_id: actionId, expires_at: new Date(Date.now() + 25_000).toISOString() });
      send('approval_result', { request_id: id, action_id: actionId, decision: 'approved', approval_id: randomUUID() });
      send('response', { ok: true, result: { moved: true }, elapsed_ms: 1 }, id);
    });
    await expect(channel.request(DEVICE_ID, {
      accountId, actionId, tool: 'fs_move', args: { path: 'a', destination: 'b' }, scopes: ['devices.control'],
    })).resolves.toMatchObject({ ok: true });
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });

  it('keeps the seven original capabilities after a v1 reconnect with an empty hello', async () => {
    socket = await connectSilentDevice((server.address() as AddressInfo).port, 1);
    const ws = socket;
    ws.send(JSON.stringify({
      type: 'hello', id: randomUUID(), v: 1, ts: new Date().toISOString(), nonce: randomBytes(16).toString('base64url'),
      payload: { host: 'test', os: 'Windows', arch: 'x64', agent_version: '1', capabilities: [] },
    }));
    ws.once('message', raw => {
      const { id, v } = JSON.parse(raw.toString());
      ws.send(JSON.stringify({ type: 'response', id, v, ts: new Date().toISOString(),
        nonce: randomBytes(16).toString('base64url'), payload: { ok: true, result: { v }, elapsed_ms: 1 } }));
    });
    await expect(ask()).resolves.toMatchObject({ ok: true, result: { v: 1 } });
    expect(channel.capabilities?.(DEVICE_ID)).toEqual([
      'fs_read', 'fs_list', 'search_files', 'get_system_info', 'fs_write', 'fs_delete', 'run_command',
    ]);
    ws.close();
  });

  it('refuses the fifth open call on one device instead of queueing it', async () => {
    socket = await connectSilentDevice((server.address() as AddressInfo).port);

    // Four calls that are never answered: the machine is being asked four things at once, which
    // is already more than a person can read.
    const open = [ask(), ask(), ask(), ask()];
    const settled = open.map((call) => call.catch((error: unknown) => error));

    // Give the channel a moment to register them all before the fifth arrives.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const fifth = await ask().catch((error: unknown) => error);

    expect(fifth).toBeInstanceOf(ProtocolError);
    expect((fifth as ProtocolError).code).toBe('E_DEVICE_BUSY');

    // A dropped socket rejects what it was carrying, so nothing is left hanging.
    socket.close();
    const outcomes = await Promise.all(settled);
    for (const outcome of outcomes) {
      expect(outcome).toBeInstanceOf(ProtocolError);
      expect((outcome as ProtocolError).code).toBe('E_DEVICE_OFFLINE');
    }
  });

  it.each(['reused', 'stale', 'future'] as const)('D09 rejects a %s inbound nonce or timestamp before relaying a result', async kind => {
    socket = await connectSilentDevice((server.address() as AddressInfo).port);
    const ws = socket;
    const nonce = randomBytes(16).toString('base64url');
    ws.once('message', raw => {
      const { id } = JSON.parse(raw.toString());
      if (kind === 'reused') {
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id: randomUUID(), type: 'heartbeat',
          nonce, ts: new Date().toISOString(), payload: { seq: 1 } }));
      }
      const skew = kind === 'reused' ? 0 : kind === 'future' ? 600_000 : -600_000;
      ws.send(JSON.stringify({ v: PROTOCOL_VERSION, id, type: 'response', nonce,
        ts: new Date(Date.now() + skew).toISOString(), payload: { ok: true, result: {}, elapsed_ms: 0 } }));
    });
    await expect(ask()).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
  });
});
