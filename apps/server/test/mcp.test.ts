/**
 * The MCP endpoint: JSON-RPC in, a real device call out.
 *
 * The device here is a stand-in that answers the way the agent does; the agent's own half is
 * covered by the dispatch suite. What this proves is the wire the client sees: the handshake, the
 * tool list, a call that reaches a device, and the refusal when the token is missing or wrong.
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, ProtocolError } from '@regency/protocol';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { attachAgentChannel, type AgentChannel } from '../src/ws/channel.js';

const EMAIL = 'mcp@example.test';
const TEST_TOKEN = 'mcp-test-token-0123456789';
const DEVICE_ID = '11111111-2222-4333-8444-555555555555';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'test-session-secret-000000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  MCP_TEST_TOKEN: TEST_TOKEN,
  MCP_TEST_DEVICE_ID: DEVICE_ID,
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);

let channel: AgentChannel | null = null;

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  getChannel: () => channel,
});

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

const keyPair = generateKeyPairSync('ed25519');
const privateKeyPem = keyPair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const publicKeyRaw = keyPair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);

let accountId = '';
let server: ReturnType<typeof createServer>;
let socket: WebSocket | null = null;

async function call(body: Record<string, unknown>, token: string | null = TEST_TOKEN) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  return app.inject({ method: 'POST', url: '/mcp', headers, payload: body });
}

/** A device that answers every request the way the agent does. */
function connectDevice(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as {
        id: string;
        type: string;
        payload: Record<string, unknown>;
      };

      if (message.type === 'challenge') {
        const signature = sign(
          null,
          Buffer.from(message.payload.nonce as string, 'utf8'),
          privateKeyPem,
        ).toString('base64');
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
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
        return;
      }

      if (message.type === 'request') {
        const tool = message.payload.tool as string;
        const args = (message.payload.args ?? {}) as Record<string, unknown>;
        ws.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            id: message.id,
            type: 'response',
            ts: new Date().toISOString(),
            nonce: randomBytes(16).toString('base64url'),
            payload: {
              ok: true,
              result: { tool, path: args.path, text: 'notes from the device' },
              elapsed_ms: 2,
            },
          }),
        );
      }
    });
  });
}

beforeEach(() => {
  resetAllRateLimiters();
});

beforeAll(async () => {
  await database.db
    .insert(invitedEmails)
    .values({ emailHash: emailHash(EMAIL) })
    .onConflictDoNothing();

  const inserted = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-mcp-user',
      email: 'not-read-here',
      emailHash: emailHash(EMAIL),
      name: 'MCP Test',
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

  await database.db.insert(devices).values({
    id: DEVICE_ID,
    accountId,
    name: 'MCP PC',
    publicKey: publicKeyRaw,
    keyAlg: 'ed25519',
    status: 'active',
  });

  await authenticator().enrol(database.db, accountId);
  await database.db.insert(deviceAccounts).values({ accountId, deviceId: DEVICE_ID, scope: ['devices.read'] });

  server = createServer();
  channel = attachAgentChannel(server, { log: app.log, database: database.db });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  socket = await connectDevice((server.address() as AddressInfo).port);
});

afterAll(async () => {
  socket?.close();
  channel?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(EMAIL)));
  await app.close();
  await database.close();
});

describe('P3 MCP endpoint', () => {
  it('E02 HTTP 503 prevents dispatch when the audit insert fails', async () => {
    const dispatch = vi.spyOn(channel!, 'request');
    const insert = vi.spyOn(database.db, 'insert').mockImplementationOnce(() => { throw new Error('audit unavailable'); });
    try {
      const response = await call({ jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: { name: 'fs_read', arguments: { path: 'notes.txt' } } });
      expect(response.statusCode).toBe(503);
      expect(insert).toHaveBeenCalledOnce();
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      insert.mockRestore();
      dispatch.mockRestore();
    }
  });

  it('A05 rejects production startup with a development token', () => {
    expect(() => loadConfig({
      NODE_ENV: 'production', DATABASE_URL: config.DATABASE_URL, SESSION_SECRET: config.SESSION_SECRET,
      EMAIL_ENCRYPTION_KEY: config.EMAIL_ENCRYPTION_KEY, GOOGLE_CLIENT_ID: config.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: config.GOOGLE_CLIENT_SECRET, PUBLIC_BASE_URL: config.PUBLIC_BASE_URL,
      MCP_BASE_URL: config.MCP_BASE_URL, MCP_TEST_TOKEN: TEST_TOKEN,
    })).toThrow(/MCP_TEST_TOKEN/);
  });

  it('A05 checks pause, account status and device status on each development request', async () => {
    const list = () => call({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    try {
      await database.db.update(accounts).set({ pausedAt: new Date() }).where(eq(accounts.id, accountId));
      expect.soft((await list()).statusCode).toBe(423);
      await database.db.update(accounts).set({ pausedAt: null, status: 'suspended' }).where(eq(accounts.id, accountId));
      expect.soft((await list()).statusCode).toBe(409);
      await database.db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));
      await database.db.update(devices).set({ status: 'pending' }).where(eq(devices.id, DEVICE_ID));
      expect.soft((await list()).statusCode).toBe(409);
    } finally {
      await database.db.update(accounts).set({ status: 'active', pausedAt: null }).where(eq(accounts.id, accountId));
      await database.db.update(devices).set({ status: 'active' }).where(eq(devices.id, DEVICE_ID));
    }
  });

  it('A03 A05 refuses a missing or empty development grant', async () => {
    const list = () => call({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    try {
      await database.db.update(deviceAccounts).set({ scope: [] }).where(eq(deviceAccounts.deviceId, DEVICE_ID));
      expect((await list()).statusCode).toBe(403);
      await database.db.delete(deviceAccounts).where(eq(deviceAccounts.deviceId, DEVICE_ID));
      expect((await list()).statusCode).toBe(409);
    } finally {
      await database.db.insert(deviceAccounts).values({ accountId, deviceId: DEVICE_ID, scope: ['devices.read'] })
        .onConflictDoUpdate({ target: [deviceAccounts.deviceId, deviceAccounts.accountId], set: { scope: ['devices.read'] } });
    }
  });

  it('refuses a call with no token, and says where to get one', async () => {
    const response = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null);
    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toContain('resource_metadata=');
  });

  it('refuses a wrong token the same way', async () => {
    const response = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'not-the-token-000000');
    expect(response.statusCode).toBe(401);
  });

  it('answers the handshake', async () => {
    const response = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { result: { protocolVersion: string; capabilities: { tools: unknown } } };
    expect(body.result.protocolVersion).toBeTruthy();
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it('lists only the tools this token could actually call', async () => {
    const response = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const body = response.json() as { result: { tools: { name: string; inputSchema: unknown }[] } };
    const names = body.result.tools.map((tool) => tool.name);

    expect(names).toContain('fs_read');
    expect(names).toContain('get_system_info');
    // Offered to a read-only token, these would fail on every call, which reads as a broken
    // server rather than a refusal.
    expect(names).not.toContain('run_command');
    expect(names).not.toContain('fs_write');
    // Post-beta tools are not in the beta catalogue at all.
    expect(names).not.toContain('screenshot');
    expect(body.result.tools.find((tool) => tool.name === 'fs_read')?.inputSchema).toBeDefined();
  });

  it('refuses a write tool that this token has no scope for', async () => {
    const response = await call({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'fs_write', arguments: { path: 'C:/Users/test/a.txt', content: 'x' } },
    });

    const body = response.json() as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32602);
    expect(body.error.message).toContain('may not call');
  });

  it.each([
    ['response', 'E_PATH_DENIED', 'The path is outside the allowed roots.'],
    ['exception', 'E_TIMEOUT', 'The action took too long and was stopped.'],
    ['unexpected', 'E_INTERNAL', 'Something failed inside the agent.'],
  ] as const)('returns only the protocol error for a device %s', async (mode, code, message) => {
    const path = 'C:/private/mcp-canary.txt';
    const detail = path + ' private-request-canary';
    const request = vi.spyOn(channel!, 'request');
    try {
      if (mode === 'response') {
        request.mockResolvedValueOnce({ ok: false, error: { code, message: detail }, elapsed_ms: 2 });
      } else {
        request.mockRejectedValueOnce(mode === 'exception'
          ? new ProtocolError(code, detail)
          : Object.assign(new Error(detail), { code: detail }));
      }
      const response = await call({
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: { name: 'fs_read', arguments: { path } },
      });
      expect(request).toHaveBeenCalledOnce();
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('canary');
      const result = response.json().result;
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text)).toEqual({ error: { code, message } });
    } finally {
      request.mockRestore();
    }
  });

  it('runs a call on the device and returns its result', async () => {
    const response = await call({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'fs_read', arguments: { path: 'C:/Users/test/notes.txt' } },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      result: { content: { type: string; text: string }[]; isError: boolean };
    };

    expect(body.result.isError).toBe(false);
    const payload = JSON.parse(body.result.content[0]!.text) as { tool: string; text: string };
    expect(payload.tool).toBe('fs_read');
    expect(payload.text).toBe('notes from the device');
  });

  it('rejects bad arguments before anything reaches the device', async () => {
    const response = await call({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'fs_read', arguments: {} },
    });

    const body = response.json() as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32602);
    expect(body.error.message).toContain('not valid');
  });

  it('rejects an unknown method and an unknown tool without crashing', async () => {
    const method = await call({ jsonrpc: '2.0', id: 5, method: 'tools/nope' });
    expect((method.json() as { error: { code: number } }).error.code).toBe(-32601);

    const tool = await call({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'format_disk', arguments: {} },
    });
    expect((tool.json() as { error: { code: number } }).error.code).toBe(-32602);
  });
});
