/**
 * The server half of a tool call: a request goes out to one device, and the answer comes back on
 * the same envelope id. The device half lives in apps/agent (ToolDispatcher), which answers with
 * that id on purpose.
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@regency/protocol';
import { authenticator } from './authenticator.js';
import { createJsonRpcHandler } from '../src/mcp/server.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails, mutationReceipts, toolCalls } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { attachAgentChannel, type AgentChannel } from '../src/ws/channel.js';

// Exercise this checkout's catalogue even when the package's dist predates a tool change.
vi.mock('@regency/mcp-tools', () => import('../../../packages/mcp-tools/src/index.js'));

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

const EMAIL = 'dispatch@example.test';

const database = createDb(config.DATABASE_URL);

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  googleOAuth: {
    exchangeCode: async () => ({ accessToken: 'dispatch-token' }),
    getIdentity: async () => ({
      sub: 'google-dispatch-user',
      email: EMAIL,
      name: 'Dispatch Test',
      emailVerified: true,
    }),
  },
});

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

function cookieHeader(setCookie: string | string[] | undefined, name: string): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(';', 1)[0] ?? '';
}

async function signIn(): Promise<string> {
  const start = await app.inject({ method: 'GET', url: '/api/auth/google' });
  const state = new URL(start.headers.location as string).searchParams.get('state');
  const callback = await app.inject({
    method: 'GET',
    url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state!)}`,
    headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
  });
  expect(callback.statusCode, callback.body).toBe(302);
  return cookieHeader(callback.headers['set-cookie'], 'regency_session');
}

type DeviceKey = { publicKeyBase64: string; privateKeyPem: string };

function newDeviceKey(): DeviceKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return {
    publicKeyBase64: raw.toString('base64'),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

let accountId = '';
let deviceId = '';
let key: DeviceKey = newDeviceKey();

beforeEach(() => {
  resetAllRateLimiters();
});

beforeAll(async () => {
  await database.db
    .insert(invitedEmails)
    .values({ emailHash: emailHash(EMAIL) })
    .onConflictDoNothing();

  // Signing in is what creates the account the device belongs to; the cookie itself is not used
  // by this suite, which talks to the channel directly.
  await signIn();
  const rows = await database.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.emailHash, emailHash(EMAIL)));
  accountId = rows[0]!.id;

  key = newDeviceKey();
  const inserted = await database.db
    .insert(devices)
    .values({
      accountId,
      name: 'Dispatch PC',
      publicKey: Buffer.from(key.publicKeyBase64, 'base64'),
      keyAlg: 'ed25519',
      status: 'active',
    })
    .returning({ id: devices.id });
  deviceId = inserted[0]!.id;
  await authenticator().enrol(database.db, accountId);
  await database.db.insert(deviceAccounts).values({ accountId, deviceId, scope: ['devices.control'] });
});

afterAll(async () => {
  await database.db.delete(mutationReceipts).where(eq(mutationReceipts.deviceId, deviceId));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(EMAIL)));
  await app.close();
  await database.close();
});

/** A device that authenticates and then answers every request the way the real agent does. */
function connectDevice(
  port: number,
  answer: (tool: string, args: Record<string, unknown>) => { payload: Record<string, unknown>; delayMs?: number },
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
    socket.on('error', reject);
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as {
        id: string;
        type: string;
        payload: Record<string, unknown>;
      };

      if (message.type === 'challenge') {
        const signature = sign(null, Buffer.from(message.payload.nonce as string, 'utf8'), key.privateKeyPem).toString('base64');
        socket.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            id: randomUUID(),
            type: 'auth',
            ts: new Date().toISOString(),
            nonce: randomBytes(16).toString('base64url'),
            payload: { device_id: deviceId, signature },
          }),
        );
        return;
      }

      if (message.type === 'auth_ok') {
        resolve(socket);
        return;
      }

      if (message.type === 'request') {
        const reply = answer(
          message.payload.tool as string,
          (message.payload.args ?? {}) as Record<string, unknown>,
        );

        const send = () =>
          socket.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              // The same id the server sent: that is the correlation.
              id: message.id,
              type: 'response',
              ts: new Date().toISOString(),
              nonce: randomBytes(16).toString('base64url'),
              payload: reply.payload,
            }),
          );

        if (reply.delayMs) {
          setTimeout(send, reply.delayMs);
        } else {
          send();
        }
      }
    });
  });
}

describe('P3 dispatch: server to device and back', () => {
  it('rejects an unknown windows_admin action before contacting the device', async () => {
    const request = vi.fn<AgentChannel['request']>();
    const endpoint = createJsonRpcHandler({ config, database: database.db, getChannel: () => ({
      capabilities: () => ['windows_admin'], isConnected: () => true, request, close() {},
    }) });
    const response = await endpoint(new Request('http://localhost/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'windows_admin', action_id: randomUUID(),
          arguments: { device: 'Dispatch PC', action: 'service_delete' } } }),
    }), { accountId, deviceId, scopes: ['devices.control'], brokerGranted: true });
    expect(await response.json()).toMatchObject({
      error: { code: -32602, message: expect.stringContaining('Arguments for windows_admin are not valid') },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('dispatches parsed move arguments once and closes the audit row before answering a retry', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const endpoint = createJsonRpcHandler({ config, database: database.db, getChannel: () => channel });
    const action = randomUUID();
    // fs_move's restored schema requires the device; the server forwards what it validated.
    const args = { device: 'dispatch pc', path: 'a.txt', destination: 'b.txt' };
    const call = () => endpoint(new Request('http://localhost/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'fs_move', arguments: args, action_id: action } }),
    }), { accountId, deviceId, scopes: ['devices.control'] });
    const received: unknown[] = [];
    try {
      const socket = await connectDevice((server.address() as AddressInfo).port, (tool, parsed) => {
        received.push({ tool, parsed });
        return { payload: { ok: true, result: { moved: true }, elapsed_ms: 1 }, delayMs: 20 };
      });
      expect(await (await call()).json()).toMatchObject({ error: { code: -32602, message: expect.stringContaining('fs_move') } });
      const send = (type: string, payload: object) => socket.send(JSON.stringify({
        type, payload, id: randomUUID(), v: PROTOCOL_VERSION, ts: new Date().toISOString(), nonce: randomBytes(16).toString('base64url'),
      }));
      send('hello', { host: 'test', os: 'Windows', arch: 'x64', agent_version: '2', capabilities: ['fs_move'] });
      await expect.poll(() => channel.capabilities?.(deviceId)).toEqual(['fs_move']);
      const list = await endpoint(new Request('http://localhost/mcp', {
        method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      }), { accountId, deviceId, scopes: ['devices.control'] });
      expect(await list.json()).toMatchObject({ result: { tools: [{ name: 'fs_move' }] } });
      expect(await (await call()).text()).toContain('moved');
      expect(await (await call()).text()).toContain(action);
      expect(received).toEqual([{ tool: 'fs_move', parsed: args }]);
      const calls = await database.db.select().from(toolCalls).where(eq(toolCalls.deviceId, deviceId));
      expect(calls).toMatchObject([{ tool: 'fs_move', outcome: 'ok' }]);
    } finally {
      channel.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('A04 rechecks the account before sending on an already authenticated socket', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    let sent = false;
    try {
      await connectDevice((server.address() as AddressInfo).port, () => {
        sent = true;
        return { payload: { ok: true, result: {}, elapsed_ms: 1 } };
      });
      await expect(channel.request(deviceId, {
        accountId, clientId: 'no-longer-consented', tool: 'fs_read',
        args: { path: 'notes.txt' }, actionId: randomUUID(), scopes: ['devices.read'],
      })).rejects.toMatchObject({ code: 'E_SCOPE_DENIED' });
      await database.db.update(accounts).set({ deletedAt: new Date() }).where(eq(accounts.id, accountId));
      await expect(channel.request(deviceId, {
        accountId, tool: 'fs_read', args: { path: 'notes.txt' }, actionId: randomUUID(), scopes: ['devices.read'],
      })).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
      expect(sent).toBe(false);
    } finally {
      await database.db.update(accounts).set({ deletedAt: null }).where(eq(accounts.id, accountId));
      channel.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('returns the device result for a read-only tool', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      await connectDevice(port, (tool, args) => ({
        payload: {
          ok: true,
          result: { tool, echo: args.path, text: 'hello from the device' },
          elapsed_ms: 1,
        },
      }));

      const answer = await channel.request(deviceId, {
        accountId,
        tool: 'fs_read',
        args: { path: 'C:/Users/test/notes.txt' },
        actionId: randomUUID(),
        scopes: ['devices.read'],
      });

      expect(answer.ok).toBe(true);
      expect(answer.result).toMatchObject({ tool: 'fs_read', text: 'hello from the device' });
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('passes the device error through instead of pretending the call worked', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      await connectDevice(port, () => ({
        payload: {
          ok: false,
          error: { code: 'E_PATH_DENIED', message: 'That path is outside the allowed roots.' },
          elapsed_ms: 1,
        },
      }));

      const answer = await channel.request(deviceId, {
        accountId,
        tool: 'fs_read',
        args: { path: 'C:/Windows/System32/config/SAM' },
        actionId: randomUUID(),
        scopes: ['devices.read'],
      });

      expect(answer.ok).toBe(false);
      expect(answer.error).toMatchObject({ code: 'E_PATH_DENIED' });
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('relays a delete result with no approval conversation', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      // The device answers as it does now: one response, nothing before it.
      await connectDevice(port, () => ({
        payload: { ok: true, result: { deleted: true }, elapsed_ms: 1 },
      }));

      await expect(
        channel.request(deviceId, {
          accountId,
          tool: 'fs_delete',
          args: { path: 'C:/Users/test/notes.txt' },
          actionId: randomUUID(),
          scopes: ['devices.control'],
        }),
      ).resolves.toMatchObject({ ok: true });
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('drops the call when no device is connected rather than hanging', async () => {
    const server = createServer();
    const channel: AgentChannel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      await expect(
        channel.request(randomUUID(), {
          accountId,
          tool: 'fs_read',
          args: { path: 'C:/Users/test/notes.txt' },
          actionId: randomUUID(),
          scopes: ['devices.read'],
        }),
      ).rejects.toMatchObject({ code: 'E_DEVICE_OFFLINE' });
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
