/**
 * R15: what a client discovers, and what it must send before anything reaches a machine.
 *
 * Two credentials, because they answer different questions. The development token is pinned to
 * read (server.ts TOKEN_SCOPES), so it proves the catalogue a read token sees. A real OAuth token
 * with `write` is the only way to reach the action_id rule at all: a mutating call on the
 * development token stops at the scope check, which would make an action_id test prove nothing.
 *
 * D9: the client names the action, once, in params.action_id.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { accountForUser } from '../src/lib/session-account.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { ProtocolError } from '@regency/protocol';

const TEST_TOKEN = 'mcp-compat-token-0123456789';
const DEVICE_ID = '99999999-8888-4777-8666-555555555555';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  // The same secret oauth-round-trip.test.ts uses, on purpose: the OAuth provider keeps its signing
  // key in the shared test database, and an app instance built with a different secret cannot use
  // it. Two suites minting tokens against one database with two secrets is what made the token
  // endpoint answer 500 here and in CI.
  SESSION_SECRET: 'oauth-round-trip-secret-0000000000',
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

/** Every call that would have gone to a machine. Nothing refused may appear here. */
const requests: { deviceId: string; tool: string; actionId: string }[] = [];

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  // A stand-in channel: it records what the server tried to send, then reports the machine away.
  getChannel: () => ({
    isConnected: () => true,
    request: async (deviceId: string, request: { tool: string; actionId: string }) => {
      requests.push({ deviceId, tool: request.tool, actionId: request.actionId });
      throw new ProtocolError('E_DEVICE_OFFLINE');
    },
    close() {},
  }),
});

const mcpResource = config.MCP_BASE_URL + '/mcp';
const createdDevices: string[] = [];

function jar() {
  const store = new Map<string, string>();
  return {
    absorb(cookies: string | string[] | undefined) {
      const list = cookies === undefined ? [] : Array.isArray(cookies) ? cookies : [cookies];
      for (const raw of list) {
        const pair = raw.split(';')[0] ?? '';
        const at = pair.indexOf('=');
        if (at > 0) store.set(pair.slice(0, at), pair.slice(at + 1));
      }
    },
    header() {
      return [...store].map(([name, value]) => name + '=' + value).join('; ');
    },
  };
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function post(token: string | null, body: Record<string, unknown>) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.inject({ method: 'POST', url: '/mcp', headers, payload: body });
}

const devCall = (body: Record<string, unknown>) => post(TEST_TOKEN, body);
const list = () => devCall({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const callTool = (name: string, params: Record<string, unknown>) =>
  devCall({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, ...params } });

async function addDevice(accountId: string) {
  await authenticator().enrol(database.db, accountId);
  const [device] = await database.db
    .insert(devices)
    .values({ accountId, name: 'Compat PC', publicKey: randomBytes(32), status: 'active' })
    .returning();
  await database.db
    .insert(deviceAccounts)
    .values({ accountId, deviceId: device!.id, scope: ['fs.write'] });
  createdDevices.push(device!.id);
  return device!.id;
}

/** A real OAuth access token with the tool scopes asked for, minted the way a client gets one. */
async function issue(toolScopes: string) {
  const email = `compat-${Date.now()}-${randomBytes(4).toString('hex')}@example.test`;
  const scope = ('openid profile email offline_access ' + toolScopes).trim();
  await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
  const password = 'compat-password-123456';

  const signUp = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email, password, name: 'Compat' },
  });
  expect([200, 422], signUp.body).toContain(signUp.statusCode);

  const signedIn = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email, password },
  });
  expect(signedIn.statusCode, signedIn.body).toBe(200);

  const account = await accountForUser(database.db, config, signedIn.json().user);
  const deviceId = await addDevice(account.id);
  const cookies = jar();
  cookies.absorb(signedIn.headers['set-cookie']);

  const redirectUri = 'http://127.0.0.1:8765/cb';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/oauth2/register',
    payload: {
      client_name: 'compat',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope,
    },
  });
  expect(reg.statusCode, reg.body.slice(0, 300)).toBe(201);
  const clientId = (reg.json() as { client_id: string }).client_id;

  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());

  const authorize = await app.inject({
    method: 'GET',
    url:
      '/api/auth/oauth2/authorize?' +
      new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope,
        state: 'state-123',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: mcpResource,
      }).toString(),
    headers: { cookie: cookies.header() },
  });
  cookies.absorb(authorize.headers['set-cookie']);
  const consentPath = String(authorize.headers.location ?? '');
  const consentQuery = consentPath.includes('?') ? consentPath.slice(consentPath.indexOf('?')) : '';

  const consent = await app.inject({
    method: 'POST',
    url: '/api/auth/oauth2/consent',
    headers: { cookie: cookies.header(), 'content-type': 'application/json' },
    payload: { accept: true, device_id: deviceId, scope, oauth_query: consentQuery.replace(/^\?/, '') },
  });
  expect(consent.statusCode, consent.body.slice(0, 300)).toBeLessThan(400);
  const consentBody = consent.json() as { url?: string };
  const location = new URL(String(consentBody.url ?? consent.headers.location ?? 'http://127.0.0.1:8765/cb'));
  const code = location.searchParams.get('code');
  expect(code).toBeTruthy();

  const token = await app.inject({
    method: 'POST',
    url: '/api/auth/oauth2/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code as string,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }).toString(),
  });
  expect(token.statusCode, token.body.slice(0, 200)).toBe(200);
  const issued = token.json() as { access_token?: string };
  expect(issued.access_token).toBeTruthy();
  return { deviceId, accessToken: issued.access_token! };
}

beforeEach(() => {
  resetAllRateLimiters();
  requests.length = 0;
});

beforeAll(async () => {
  await database.db.insert(invitedEmails).values({ emailHash: hashEmail('compat-dev@example.test') }).onConflictDoNothing();

  const inserted = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-mcp-compat-user',
      email: 'not-read-here',
      emailHash: hashEmail('compat-dev@example.test'),
      name: 'MCP Compatibility Test',
      status: 'active',
    })
    .onConflictDoNothing()
    .returning({ id: accounts.id });

  const accountId =
    inserted[0]?.id ??
    (
      await database.db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.emailHash, hashEmail('compat-dev@example.test')))
    )[0]!.id;

  await authenticator().enrol(database.db, accountId);
  // onConflictDoNothing: a second run against the same scratch database must not fail here, or a
  // real failure in a test would be hidden behind a setup error.
  await database.db.insert(devices).values({
    id: DEVICE_ID,
    accountId,
    name: 'Compat Dev PC',
    publicKey: randomBytes(32),
    keyAlg: 'ed25519',
    status: 'active',
  }).onConflictDoNothing();
  await database.db
    .insert(deviceAccounts)
    .values({ accountId, deviceId: DEVICE_ID, scope: ['fs.read'] })
    .onConflictDoNothing();
});

afterAll(async () => {
  for (const id of createdDevices) {
    await database.db.delete(deviceAccounts).where(eq(deviceAccounts.deviceId, id));
    await database.db.delete(devices).where(eq(devices.id, id));
  }
  // The accounts stay: a mutation receipt references them, and this database is scratch, dropped
  // by the runner. Deleting them here would fail on that reference and hide a real teardown error.
  await app.close();
  await database.close();
});

describe('R15 what a client discovers', () => {
  it('lists only the tools this token could call, each with an object input schema', async () => {
    const body = (await list()).json() as {
      result: { tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] };
    };
    const tools = body.result.tools;
    const names = tools.map((tool) => tool.name);

    // A read token: the read tools, and never a write tool it is guaranteed to be refused on.
    expect(names).toEqual(expect.arrayContaining(['fs_read', 'fs_list', 'search_files', 'get_system_info']));
    expect(names).not.toContain('fs_write');
    expect(names).not.toContain('run_command');
    expect(names).not.toContain('ui_click');

    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
      // A client validates against this before it sends anything, so it has to be there.
      expect(tool.inputSchema.properties).toBeTypeOf('object');
    }
  });

  it('describes fs_read the way the tool actually parses it', async () => {
    const body = (await list()).json() as {
      result: { tools: { name: string; inputSchema: Record<string, unknown> }[] };
    };
    const fsRead = body.result.tools.find((tool) => tool.name === 'fs_read')!;
    const schema = fsRead.inputSchema as {
      properties: Record<string, { type?: string }>;
      required?: string[];
    };

    expect(schema.properties.path).toMatchObject({ type: 'string' });
    expect(schema.required).toContain('path');
    // A defaulted field is not required: a client that leaves it out is still valid.
    expect(schema.required ?? []).not.toContain('encoding');
  });

  it('refuses a tool it does not list, without asking the machine', async () => {
    const response = await callTool('fs_teleport', { arguments: {} });
    const body = response.json() as { error?: { code: number; message: string } };

    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain('fs_teleport');
    expect(requests).toHaveLength(0);
  });
});

describe('R15 the action_id contract, before the device', () => {
  it('refuses a mutating call with no action_id and sends the machine nothing', async () => {
    const { accessToken } = await issue('write');
    const response = await post(accessToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'fs_write', arguments: { path: 'C:\\notes.txt', content: 'hello' } },
    });
    const body = response.json() as { error?: { code: number; message: string } };

    expect(response.statusCode).toBe(400);
    expect(body.error?.code).toBe(-32602);
    expect(body.error?.message).toContain('action_id');
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['too short', 'abc'],
    ['one short of the minimum', 'a'.repeat(15)],
    ['one past the maximum', 'a'.repeat(65)],
    ['outside the charset', 'not an action id at all'],
    ['not a string', 12345],
  ])('refuses an action_id that is %s, before the device', async (_why, actionId) => {
    const { accessToken } = await issue('write');
    const response = await post(accessToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'fs_write',
        action_id: actionId,
        arguments: { path: 'C:\\notes.txt', content: 'hello' },
      },
    });
    const body = response.json() as { error?: { code: number } };

    expect(response.statusCode).toBe(400);
    expect(body.error?.code).toBe(-32602);
    expect(requests).toHaveLength(0);
  });

  it('passes a valid action_id to the machine unchanged', async () => {
    const { accessToken, deviceId } = await issue('write');
    // Unique per run: the device-side journal is idempotent, so a reused id is answered with the
    // receipt of the first call and never reaches the machine again.
    const actionId = randomUUID();
    await post(accessToken, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'fs_write',
        action_id: actionId,
        arguments: { path: 'C:\\notes.txt', content: 'hello' },
      },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({ deviceId, tool: 'fs_write', actionId });
  });

  it('does not make a read carry an action_id', async () => {
    const { accessToken, deviceId } = await issue('write');
    const response = await post(accessToken, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'fs_read', arguments: { path: 'C:\\notes.txt' } },
    });

    expect(response.statusCode).not.toBe(400);
    expect(requests).toHaveLength(1);
    // The client sent no action_id; the channel still carries an id of its own for correlation.
    expect(requests[0]).toMatchObject({ deviceId, tool: 'fs_read' });
    expect(requests[0]!.actionId).not.toBe('');
  });
});
