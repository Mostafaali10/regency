/**
 * R17: what a client is told when a call cannot be made.
 *
 * A tool failure is something the caller can act on, so it comes back as a result with a code and
 * a sentence, not as a server fault. Two things must never ride along with it: an internal path
 * from this codebase, and the arguments the caller sent. A client that echoes either one into a
 * chat has leaked a file path the person never asked it to repeat.
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProtocolError } from '@regency/protocol';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';

const TEST_TOKEN = 'mcp-diag-token-0123456789';
const DEVICE_ID = '77777777-6666-4555-8444-333333333333';
const ASKED_FOR = 'C:\\Users\\owner\\private\\taxes-2026.txt';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'mcp-diag-secret-00000000000000000000',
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

/** What the stand-in machine does when it is asked: throw, or answer. */
let failure: Error | null = new ProtocolError('E_DEVICE_OFFLINE');

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  getChannel: () => ({
    isConnected: () => true,
    request: async () => {
      throw failure;
    },
    close() {},
  }),
});

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

async function call(body: Record<string, unknown>, token: string | null = TEST_TOKEN) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.inject({ method: 'POST', url: '/mcp', headers, payload: body });
}

const askForAFile = (id = 9) =>
  call({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'fs_read', arguments: { path: ASKED_FOR } },
  });

/** The tool error a client would read, or null when the answer was not a tool error. */
function toolError(response: Awaited<ReturnType<typeof call>>): { code: string; message: string } | null {
  const body = response.json() as { result?: { isError?: boolean; content?: { text: string }[] } };
  if (!body.result?.isError) return null;
  const parsed = JSON.parse(body.result.content![0]!.text) as { error?: { code: string; message: string } };
  return parsed.error ?? null;
}

beforeEach(() => {
  resetAllRateLimiters();
  failure = new ProtocolError('E_DEVICE_OFFLINE');
});

beforeAll(async () => {
  await database.db.insert(invitedEmails).values({ emailHash: emailHash('mcp-diag@example.test') }).onConflictDoNothing();
  const [account] = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-mcp-diag-user',
      email: 'not-read-here',
      emailHash: emailHash('mcp-diag@example.test'),
      name: 'MCP Diagnostics Test',
      status: 'active',
    })
    .onConflictDoNothing()
    .returning({ id: accounts.id });

  const accountId =
    account?.id ??
    (await database.db.select({ id: accounts.id }).from(accounts)).find(() => true)!.id;

  await database.db.insert(devices).values({
    id: DEVICE_ID,
    accountId,
    name: 'Diag PC',
    publicKey: randomBytes(32),
    keyAlg: 'ed25519',
    status: 'active',
  }).onConflictDoNothing();
  await database.db
    .insert(deviceAccounts)
    .values({ accountId, deviceId: DEVICE_ID, scope: ['devices.read'] })
    .onConflictDoNothing();
});

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('R17 what a client is told when a call cannot be made', () => {
  it.each([
    ['E_DEVICE_OFFLINE', 'The device is not connected.'],
    ['E_DEVICE_BUSY', 'The device already has as many calls open as it will take at once.'],
    ['E_TIMEOUT', 'The action took too long and was stopped.'],
    ['E_SCOPE_DENIED', 'The token does not carry the scope this tool needs.'],
  ] as const)('answers %s as a tool failure the caller can act on', async (code, sentence) => {
    failure = new ProtocolError(code);
    const response = await askForAFile();

    // A tool failure is a result, not a server fault: a 500 would tell the client we broke.
    expect(response.statusCode).toBe(200);
    const error = toolError(response);
    expect(error?.code).toBe(code);
    expect(error?.message).toBe(sentence);
  });

  it('never repeats the arguments the caller sent, or a path from this codebase', async () => {
    for (const code of ['E_DEVICE_OFFLINE', 'E_DEVICE_BUSY', 'E_TIMEOUT', 'E_SCOPE_DENIED'] as const) {
      failure = new ProtocolError(code);
      const body = (await askForAFile()).body;

      expect(body).not.toContain(ASKED_FOR);
      expect(body).not.toContain('taxes-2026');
      expect(body).not.toContain('apps/server');
      expect(body).not.toContain('node_modules');
      expect(body).not.toContain('.ts:');
      expect(body).not.toContain('    at ');
    }
  });

  it('reports an unexpected failure by its code, not by a stack trace', async () => {
    failure = new Error('socket hang up');
    const response = await askForAFile();

    expect(response.statusCode).toBe(200);
    const error = toolError(response);
    expect(error?.code).toBe('E_INTERNAL');
    expect(response.body).not.toContain('    at ');
    expect(response.body).not.toContain(ASKED_FOR);
  });

  it('tells a client with no token, or a wrong one, what is missing', async () => {
    for (const token of [null, 'not-the-token-000000']) {
      const response = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, token);
      const body = response.json() as { error?: { code: number | string; message: string } };

      expect(response.statusCode).toBe(401);
      // The endpoint answers a missing or wrong bearer as a JSON-RPC error, so the client reads a
      // sentence rather than an HTML page or a stack.
      expect(body.error).toBeTruthy();
      expect(body.error?.message).toMatch(/authorization|token/i);
      // The sentence says what to do; it does not describe how the endpoint is built.
      expect(body.error?.message).not.toContain('apps/server');
      expect(response.body).not.toContain('    at ');
    }
  });
});
