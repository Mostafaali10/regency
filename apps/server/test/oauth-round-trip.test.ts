import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { oauthTestSecret } from './oauth-test-config.js';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { authOauthConsent } from '../src/db/auth-schema.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { accountForUser } from '../src/lib/session-account.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: oauthTestSecret,
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const targets: string[] = [];
const app = await buildApp(config, {
  checkDatabase: () => database.ping(), database: database.db,
  getChannel: () => ({
    isConnected: id => id !== deviceId,
    request: async id => {
      targets.push(id);
      throw new Error('offline');
    },
    close() {},
  }),
});

afterAll(async () => {
  for (const id of createdDevices) {
    await database.db.delete(devices).where(eq(devices.id, id));
  }
  await app.close();
  await database.close();
});

const mcpResource = config.MCP_BASE_URL + '/mcp';

function jar(): { absorb: (cookies: string | string[] | undefined) => void; header: () => string } {
  const store = new Map<string, string>();
  return {
    absorb(cookies) {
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

let accessToken = '';
let refreshToken = '';
let clientId = '';
let deviceId = '';

const createdDevices: string[] = [];
const primaryEmail = 'oauth-flow-' + Date.now() + '@example.test';
async function addDevice(accountId: string) {
  await authenticator().enrol(database.db, accountId);
  const [device] = await database.db.insert(devices)
    .values({ accountId, name: 'Test PC', publicKey: randomBytes(32), status: 'active' })
    .returning();
  await database.db.insert(deviceAccounts).values({ accountId, deviceId: device!.id, scope: ['devices.control'] });
  createdDevices.push(device!.id);
  return device!.id;
}

async function beginAuthorization(toolScopes: string, address: string) {
  const email = address;
  const scope = ('openid profile email offline_access ' + toolScopes).trim();
  await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
  const password = 'oauth-flow-password-123456';

  const signUp = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email, password, name: 'OAuth Flow' },
  });
  expect([200, 422], signUp.body).toContain(signUp.statusCode);

  const signedIn = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email, password },
  });
  expect(signedIn.statusCode, signedIn.body).toBe(200);

  const account = await accountForUser(database.db, config, signedIn.json().user);
  const selected = address !== primaryEmail ? await addDevice(account.id) : (deviceId ||= await addDevice(account.id));
  const cookies = jar();
  cookies.absorb(signedIn.headers['set-cookie']);

  const redirectUri = 'http://127.0.0.1:8765/cb';
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/oauth2/register',
    payload: {
      client_name: 'round trip',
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

  const authorizeUrl =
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
    }).toString();

  const authorize = await app.inject({
    method: 'GET',
    url: authorizeUrl,
    headers: { cookie: cookies.header() },
  });
  cookies.absorb(authorize.headers['set-cookie']);

  // The authorize step carries the OAuth query forward in the consent page's URL, so the
  // consent call has to arrive with the same query or it has no request to consent to.
  const consentPath = String(authorize.headers.location ?? '');
  const consentQuery = consentPath.includes('?') ? consentPath.slice(consentPath.indexOf('?')) : '';
  return { account, clientId, consentQuery, cookies, redirectUri, scope, selected, verifier };
}

async function issue(toolScopes: string, address = primaryEmail) {
  const { clientId, consentQuery, cookies, redirectUri, scope, selected, verifier } =
    await beginAuthorization(toolScopes, address);
  if (address !== primaryEmail) {
    const foreign = await app.inject({
      method: 'POST', url: '/api/auth/oauth2/consent',
      headers: { cookie: cookies.header(), 'content-type': 'application/json' },
      payload: { accept: true, device_id: deviceId, scope, oauth_query: consentQuery.slice(1) },
    });
    expect(foreign.statusCode).toBe(400);
  }
  const consent = await app.inject({
    method: 'POST',
    url: '/api/auth/oauth2/consent',
    headers: { cookie: cookies.header(), 'content-type': 'application/json' },
    payload: { accept: true, device_id: selected, scope, oauth_query: consentQuery.replace(/^\?/, '') },
  });
  cookies.absorb(consent.headers['set-cookie']);
  // The consent endpoint answers with JSON: the redirect it would have sent, code included.
  const consentBody = consent.json() as { redirect?: boolean; url?: string };
  const consentLocation = String(consentBody.url ?? consent.headers.location ?? '');

  expect(consent.statusCode).toBeLessThan(400);
  const location = new URL(consentLocation || 'http://127.0.0.1:8765/cb');
  const code = location.searchParams.get('code');
  expect(code).toBeTruthy();

  const client = await app.inject({
    method: 'GET', url: '/api/auth/oauth2/public-client?client_id=' + encodeURIComponent(clientId),
    headers: { cookie: cookies.header() },
  });
  expect(client.json().client_name).toBe('round trip');
  const grants = await app.inject({ method: 'GET', url: '/api/clients', headers: { cookie: cookies.header() } });
  expect(grants.json()).toContainEqual(expect.objectContaining({
    client_id: clientId, device_id: selected, name: 'round trip',
    scopes: scope.split(' '),
  }));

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
  // The body carries an access token. Logging it, even truncated, puts a live credential in a CI
  // log, and a CI log outlives the run that wrote it.
  expect(token.statusCode).toBe(200);
  const issued = token.json() as { access_token?: string; token_type?: string; refresh_token?: string };
  expect(issued.access_token).toBeTruthy();
  expect(issued.token_type).toBe('Bearer');
  return { device: selected, accessToken: issued.access_token!, refreshToken: issued.refresh_token ?? '', clientId };
}

function list(token: string) {
  return app.inject({
    method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + token },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
}

beforeAll(async () => {
  ({ accessToken, refreshToken, clientId } = await issue('devices.read devices.control'));
});

describe('a client walks the whole OAuth flow and gets a token', () => {
  it('R05 refuses consent when admission is pending despite a valid session and device grant', async () => {
    const { account, clientId, cookies, scope, selected, consentQuery } =
      await beginAuthorization('devices.read', 'waiting-' + primaryEmail);
    expect(consentQuery.length).toBeGreaterThan(1);
    await database.db.update(accounts).set({ admission: 'waiting' }).where(eq(accounts.id, account.id));
    const response = await app.inject({
      method: 'POST', url: '/api/auth/oauth2/consent',
      headers: { cookie: cookies.header(), 'content-type': 'application/json' },
      payload: { accept: true, device_id: selected, scope, oauth_query: consentQuery.slice(1) },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).not.toHaveProperty('url');
    expect(await database.db.select().from(authOauthConsent).where(eq(authOauthConsent.clientId, clientId))).toHaveLength(0);
  });

  it('R05 rechecks admission when using a previously issued token', async () => {
    const [device] = await database.db.select().from(devices).where(eq(devices.id, deviceId));
    const owner = eq(accounts.id, device!.accountId);
    expect((await list(accessToken)).statusCode).toBe(200);
    await database.db.update(accounts).set({ admission: 'waiting' }).where(owner);
    try {
      expect((await list(accessToken)).statusCode).toBe(409);
    } finally {
      await database.db.update(accounts).set({ admission: 'admitted' }).where(owner);
    }
    expect((await list(accessToken)).statusCode).toBe(200);
  });

  it('A01 refuses an identity-only token even on a writable device', async () => {
    const anonymous = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    expect(anonymous.statusCode).toBe(401);
    expect(String(anonymous.headers['www-authenticate'] ?? '')).toContain('oauth-protected-resource');

    const identity = await issue('');
    const accessToken = identity.accessToken;
    expect((await list(accessToken)).statusCode).toBe(403);
  });

  it('A01 intersects signed scopes, live client consent and device permissions', async () => {
    const permissions = async () => {
      const response = await list(accessToken);
      expect(response.statusCode, response.body).toBe(200);
      return response.json().result.tools.map((tool: { name: string }) => tool.name);
    };
    // D30: there is no write-only grant any more. One `devices.control` grant covers writing a
    // file and running a program, so a control token sees both; per-client consent is what
    // narrows a connector back to reading.
    expect(await permissions()).toContain('fs_write');
    expect(await permissions()).toContain('run_command');
    await database.db.update(deviceAccounts).set({ scope: ['devices.read'] }).where(eq(deviceAccounts.deviceId, deviceId));
    expect(await permissions()).not.toContain('fs_write');
    expect(await permissions()).not.toContain('run_command');
    await database.db.update(deviceAccounts).set({ scope: ['devices.control'] }).where(eq(deviceAccounts.deviceId, deviceId));
    await database.db.update(authOauthConsent).set({ scopes: ['devices.read'] })
      .where(eq(authOauthConsent.clientId, clientId));
    expect(await permissions()).not.toContain('fs_write');
    expect(await permissions()).toContain('fs_read');
    const other = await issue('devices.read');
    await database.db.update(authOauthConsent).set({ scopes: ['devices.read', 'devices.control'] })
      .where(eq(authOauthConsent.clientId, other.clientId));
    expect((await list(other.accessToken)).json().result.tools).not.toContainEqual(expect.objectContaining({ name: 'fs_write' }));
    await database.db.delete(authOauthConsent).where(eq(authOauthConsent.clientId, other.clientId));
    expect((await list(other.accessToken)).statusCode).toBe(403);
  });

  it('A03 refuses an existing OAuth token after its device grant disappears', async () => {
    const [grant] = await database.db.delete(deviceAccounts).where(eq(deviceAccounts.deviceId, deviceId)).returning();
    try {
      expect((await list(accessToken)).statusCode).toBe(409);
    } finally {
      await database.db.insert(deviceAccounts).values(grant!);
    }
  });
  it('A02 never switches to another connected device or crosses accounts', async () => {
    const other = await issue('devices.read', 'other-' + primaryEmail);
    const [owner] = await database.db.select().from(devices).where(eq(devices.id, deviceId));
    const alternate = await addDevice(owner!.accountId);
    const read = (token: string, target: string) => app.inject({
      method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + token },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'fs_read', device_id: target, arguments: { path: 'file.txt' },
      } },
    });
    await read(accessToken, other.device);
    await read(other.accessToken, deviceId);
    expect(targets).toEqual([deviceId, other.device]);
    await database.db.update(devices).set({ status: 'revoked', revokedAt: new Date() }).where(eq(devices.id, deviceId));
    try {
      expect((await read(accessToken, alternate)).statusCode).toBe(409);
      expect(targets).toHaveLength(2);
    } finally {
      await database.db.update(devices).set({ status: 'active', revokedAt: null }).where(eq(devices.id, deviceId));
    }
  });

  /**
   * P3's own acceptance line: the connection still works an hour later without registering again.
   * An access token lives an hour; what has to carry the client past that is the refresh grant, on
   * the same registration. Nothing in this test waits an hour: it proves the grant works and that
   * the token it mints is accepted where the first one was.
   */
  it('A02 refreshes the device-bound access token without registering again', async () => {
    expect(refreshToken, 'no refresh token was issued').toBeTruthy();

    const refreshed = await app.inject({
      method: 'POST',
      url: '/api/auth/oauth2/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
      }).toString(),
    });
    expect(refreshed.statusCode, refreshed.body.slice(0, 300)).toBe(200);

    const next = refreshed.json() as { access_token?: string; refresh_token?: string };
    expect(next.access_token).toBeTruthy();
    expect(next.access_token).not.toBe(accessToken);
    expect(JSON.parse(Buffer.from(next.access_token!.split('.')[1]!, 'base64url').toString()).device_id).toBe(deviceId);

    const listed = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { authorization: 'Bearer ' + next.access_token },
      payload: { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    const body = listed.json() as { result?: { tools?: { name: string }[] } };
    expect(body.result?.tools?.length ?? 0).toBeGreaterThan(0);
  });
});


/**
 * The stop switch, end to end: a token that worked a moment ago stops working the moment the
 * account is stopped, and works again when it is started. Driven through the database rather than
 * the API because what this proves is that the gate is on the request, not on the credential.
 */
describe('the stop switch on an account', () => {
  it('refuses a working token while the account is stopped, and answers again after', async () => {
    const [row] = await database.db
      .select({ accountId: devices.accountId })
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1);
    expect(row, 'the flow above paired a device').toBeTruthy();
    const accountId = row!.accountId;

    const call = () =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: 'Bearer ' + accessToken },
        payload: { jsonrpc: '2.0', id: 9, method: 'tools/list' },
      });

    await database.db
      .update(accounts)
      .set({ pausedAt: new Date(), pausedReason: 'left the room' })
      .where(eq(accounts.id, accountId));

    const refused = await call();
    expect(refused.statusCode, refused.body).toBe(423);
    expect(refused.json()).toMatchObject({
      error: { code: 'E_PAUSED', message: 'left the room' },
    });

    await database.db
      .update(accounts)
      .set({ pausedAt: null, pausedReason: null })
      .where(eq(accounts.id, accountId));

    const allowed = await call();
    expect(allowed.statusCode, allowed.body).toBe(200);
  });
});

