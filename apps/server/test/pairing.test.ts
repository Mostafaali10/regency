import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { MessageSchema, PROTOCOL_VERSION } from '@regency/protocol';
import { readFileSync } from 'node:fs';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails, pairingRequests } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { attachAgentChannel } from '../src/ws/channel.js';
import {
  activePairingStore,
  formatPairCode,
  issueShortPairCode,
  normalizePairCode,
  peekPairCode,
  takePairCode,
} from '../src/lib/pairing-codes.js';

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

const ACCOUNT_EMAIL = 'pairing@example.test';

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  googleOAuth: {
    exchangeCode: async () => ({ accessToken: 'pairing-access-token' }),
    getIdentity: async (accessToken: string) => {
      if (accessToken !== 'pairing-access-token') {
        throw new Error('invalid test access token');
      }
      return {
        sub: 'google-pairing-user',
        email: ACCOUNT_EMAIL,
        name: 'Pairing Test',
        emailVerified: true,
      };
    },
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

/**
 * Sign in the way the dashboard does (D18).
 *
 * better-auth cannot be driven through Google from a test, so the test build enables email and
 * password (src/lib/auth.ts) and this produces the same session row the real flow produces. The
 * cookie name is better-auth's, and it is the cookie the device routes read.
 */
const TEST_PASSWORD = 'pairing-test-password-123456';

async function signIn(): Promise<string> {
  const signUp = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email: ACCOUNT_EMAIL, password: TEST_PASSWORD, name: 'Pairing Test' },
  });
  // 422 means the user already exists from an earlier run in the shared database.
  expect([200, 422], signUp.body).toContain(signUp.statusCode);

  const signedIn = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email: ACCOUNT_EMAIL, password: TEST_PASSWORD },
  });
  expect(signedIn.statusCode, signedIn.body).toBe(200);

  const cookie = cookieHeader(signedIn.headers['set-cookie'], 'better-auth.session_token');
  expect(cookie, 'no better-auth session cookie').not.toBe('');

  return cookie;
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

type PairAttempt = { pairCode: string; verifier: string; state: string };

/** Walk the in-app flow up to the confirm: start, Google callback, back to the loopback. */
async function startPairing(): Promise<PairAttempt> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const appState = randomBytes(8).toString('hex');

  const start = await app.inject({
    method: 'GET',
    url:
      '/api/pair/native/start?redirect_uri=' +
      encodeURIComponent('http://127.0.0.1:51234/pair/callback') +
      `&code_challenge=${challenge}&state=${appState}`,
  });
  expect(start.statusCode, start.body).toBe(302);
  // The callback lands on /api/auth/google/callback, so the state cookie must be scoped to the
  // whole site. Scoping it to /api/pair made a real browser fail while these tests passed,
  // because a test sends the cookie header by hand.
  expect(start.headers['set-cookie']?.toString()).toContain('Path=/;');

  const state = new URL(start.headers.location as string).searchParams.get('state');
  const callback = await app.inject({
    method: 'GET',
    // The same callback the browser flow uses: the pair_state cookie is what tells them apart.
    url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state!)}`,
    headers: { cookie: cookieHeader(start.headers['set-cookie'], 'pair_state') },
  });
  expect(callback.statusCode, callback.body).toBe(302);

  const back = new URL(callback.headers.location as string);
  expect(back.hostname).toBe('127.0.0.1');
  expect(back.searchParams.get('state')).toBe(appState);
  const pairCode = back.searchParams.get('pair_code');
  expect(pairCode).toBeTruthy();

  return { pairCode: pairCode!, verifier, state: appState };
}

async function confirmPairing(
  name: string,
  key: DeviceKey = newDeviceKey(),
): Promise<{ deviceId: string; status: string; key: DeviceKey }> {
  const attempt = await startPairing();
  const confirmed = await app.inject({
    method: 'POST',
    url: '/api/pair/confirm',
    payload: {
      pair_code: attempt.pairCode,
      code_verifier: attempt.verifier,
      public_key: key.publicKeyBase64,
      key_alg: 'ed25519',
      device: { name, host: 'TEST-PC', os: 'Windows', agent_version: '0.1.0' },
    },
  });
  expect(confirmed.statusCode, confirmed.body).toBe(201);
  const body = confirmed.json() as { device_id: string; status: string };
  return { deviceId: body.device_id, status: body.status, key };
}

const passkey = authenticator();
let sessionCookie = '';
let accountId = '';

/** Each device test starts from zero devices, so the cap is the test's own doing. */
async function revokeAllDevices(): Promise<void> {
  await database.db
    .update(devices)
    .set({ status: 'revoked', revokedAt: new Date() })
    .where(eq(devices.accountId, accountId));
}

// The sign-in start is rate limited to 20 per window, which is the point of it. This file pairs
// more machines than one person would, so each case starts with a clear window.
beforeEach(() => {
  resetAllRateLimiters();
});

beforeAll(async () => {
  await database.db
    .insert(invitedEmails)
    .values({ emailHash: emailHash(ACCOUNT_EMAIL) })
    .onConflictDoNothing();
  sessionCookie = await signIn();

  // The account row is created the first time an authenticated route needs it (D18), so the
  // device list is what makes it exist. Reading it before that would find nothing.
  const listed = await app.inject({
    method: 'GET',
    url: '/api/devices',
    headers: { cookie: sessionCookie },
  });
  expect(listed.statusCode, listed.body).toBe(200);

  const rows = await database.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.emailHash, emailHash(ACCOUNT_EMAIL)));
  accountId = rows[0]!.id;
  await passkey.enrol(database.db, accountId);
});

afterAll(async () => {
  // Only this test's account: the suites share a database and run in parallel.
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(ACCOUNT_EMAIL)));
  await app.close();
  await database.close();
});

async function activate(name: string) {
  const machine = await confirmPairing(name);
  expect(machine.status).toBe('pending');
  const proof = await passkey.confirm(app, sessionCookie, 'device.add', machine.deviceId);
  const approved = await app.inject({ method: 'POST', url: '/api/devices/' + machine.deviceId + '/approve',
    headers: { cookie: sessionCookie, 'x-regency-step-up': proof } });
  expect(approved.statusCode, approved.body).toBe(200);
  return { ...machine, status: approved.json().status };
}

describe('P2 pairing', () => {
  it('walks the in-app sign-in to a pair code without ever using a session cookie', async () => {
    const attempt = await startPairing();
    expect(attempt.pairCode.length).toBeGreaterThan(20);
  });

  it('shows the account email before the person confirms', async () => {
    const attempt = await startPairing();
    const identified = await app.inject({
      method: 'POST',
      url: '/api/pair/identify',
      payload: { pair_code: attempt.pairCode, code_verifier: attempt.verifier },
    });
    expect(identified.statusCode, identified.body).toBe(200);
    expect(identified.json()).toEqual({ email: ACCOUNT_EMAIL });
  });

  it('refuses a verifier that does not match the challenge', async () => {
    const attempt = await startPairing();
    const identified = await app.inject({
      method: 'POST',
      url: '/api/pair/identify',
      payload: { pair_code: attempt.pairCode, code_verifier: 'not-the-verifier' },
    });
    expect(identified.statusCode).toBe(400);
    expect(identified.json()).toMatchObject({ code: 'E_PAIR_CODE_INVALID' });
  });

  it('refuses a redirect that is not a loopback listener', async () => {
    const challenge = createHash('sha256').update('v').digest('base64url');
    const start = await app.inject({
      method: 'GET',
      url:
        '/api/pair/native/start?redirect_uri=' +
        encodeURIComponent('https://attacker.example/cb') +
        `&code_challenge=${challenge}&state=abcdefgh`,
    });
    expect(start.statusCode).toBe(400);
    expect(start.json()).toMatchObject({ code: 'E_BAD_REDIRECT' });
  });

  it('D04 keeps the first device pending, including after the last revocation', async () => {
    await revokeAllDevices();
    expect((await confirmPairing('Previous')).status).toBe('pending');
    await revokeAllDevices();
    const first = await confirmPairing('Studio PC');
    expect(first.status).toBe('pending');

    const list = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { cookie: sessionCookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    const rows = list.json() as { id: string; name: string; status: string }[];
    expect(rows.some((row) => row.id === first.deviceId && row.status === 'pending')).toBe(true);
  });

  it('sets what a machine allows, and refuses a scope it does not know', async () => {
    await revokeAllDevices();
    const device = await activate('Scope PC');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/devices/${device.deviceId}/scopes`,
      headers: { cookie: sessionCookie,
        'x-regency-step-up': await passkey.confirm(app, sessionCookie, 'device.scopes', device.deviceId, ['devices.control']) },
      payload: { scopes: ['devices.control'] },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    // Write implies read: a machine that may change a file may read it, and a grant that said
    // otherwise would fail every call in a way nobody could explain.
    expect((updated.json() as { scopes: string[] }).scopes).toEqual(['devices.read', 'devices.control']);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { cookie: sessionCookie },
    });
    const rows = listed.json() as { id: string; scopes: string[]; connected: boolean }[];
    expect(rows.find((row) => row.id === device.deviceId)?.scopes).toEqual(['devices.read', 'devices.control']);
    // Approved, but no agent socket is open: the dashboard must not be told the machine is online.
    expect(rows.find((row) => row.id === device.deviceId)?.connected).toBe(false);

    const unknown = await app.inject({
      method: 'PUT',
      url: `/api/devices/${device.deviceId}/scopes`,
      headers: { cookie: sessionCookie },
      payload: { scopes: ['fs.root'] },
    });
    expect(unknown.statusCode).toBe(400);

    const stranger = await app.inject({
      method: 'PUT',
      url: '/api/devices/00000000-0000-4000-8000-000000000000/scopes',
      headers: { cookie: sessionCookie },
      payload: { scopes: ['devices.read'] },
    });
    expect(stranger.statusCode).toBe(404);
  });

  it('answers with the existing device when the same machine pairs again', async () => {
    await revokeAllDevices();
    const key = newDeviceKey();
    const first = await confirmPairing('Studio PC', key);

    const attempt = await startPairing();
    const again = await app.inject({
      method: 'POST',
      url: '/api/pair/confirm',
      payload: {
        pair_code: attempt.pairCode,
        code_verifier: attempt.verifier,
        public_key: key.publicKeyBase64,
      },
    });

    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ device_id: first.deviceId, status: 'pending' });
  });

  it('cannot confirm the same pair code twice', async () => {
    await revokeAllDevices();
    const attempt = await startPairing();
    const key = newDeviceKey();
    const payload = {
      pair_code: attempt.pairCode,
      code_verifier: attempt.verifier,
      public_key: key.publicKeyBase64,
    };
    const first = await app.inject({ method: 'POST', url: '/api/pair/confirm', payload });
    expect(first.statusCode, first.body).toBe(201);
    const second = await app.inject({ method: 'POST', url: '/api/pair/confirm', payload });
    expect(second.statusCode).toBe(400);
    expect(second.json()).toMatchObject({ code: 'E_PAIR_CODE_INVALID' });
  });

  it('holds a second device pending until the dashboard approves it', async () => {
    await revokeAllDevices();
    const first = await activate('Studio PC');
    expect(first.status).toBe('active');
    const second = await confirmPairing('Laptop');
    expect(second.status).toBe('pending');

    const approved = await app.inject({
      method: 'POST',
      url: `/api/devices/${second.deviceId}/approve`,
      headers: { cookie: sessionCookie, 'x-regency-step-up': await passkey.confirm(app, sessionCookie, 'device.add', second.deviceId) },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({ status: 'active' });
  });

  it('refuses a third device on the same account', async () => {
    await revokeAllDevices();
    await confirmPairing('One');
    await confirmPairing('Two');
    const attempt = await startPairing();
    const key = newDeviceKey();
    const third = await app.inject({
      method: 'POST',
      url: '/api/pair/confirm',
      payload: {
        pair_code: attempt.pairCode,
        code_verifier: attempt.verifier,
        public_key: key.publicKeyBase64,
      },
    });
    expect(third.statusCode).toBe(409);
    expect(third.json()).toMatchObject({ code: 'E_DEVICE_LIMIT' });
  });

  it('answers 404 for a device the account does not own', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: `/api/devices/${randomUUID()}/revoke`,
      headers: { cookie: sessionCookie },
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('P2 approval and suspension rules', () => {
  it.each(['dashboard', 'native'])('R05 refuses a %s code issued before admission changed to waiting', async source => {
    await revokeAllDevices();
    let code: { pair_code: string; code_verifier?: string };
    if (source === 'dashboard') {
      const issued = await app.inject({
        method: 'POST', url: '/api/pair/codes', headers: { cookie: sessionCookie },
      });
      expect(issued.statusCode).toBe(201);
      code = { pair_code: issued.json().code };
    } else {
      const attempt = await startPairing();
      code = { pair_code: attempt.pairCode, code_verifier: attempt.verifier };
    }
    const key = newDeviceKey();
    const confirm = () => app.inject({
      method: 'POST', url: '/api/pair/confirm',
      payload: { ...code, public_key: key.publicKeyBase64, key_alg: 'ed25519' },
    });
    const counts = () => Promise.all([
      database.db.$count(devices, eq(devices.accountId, accountId)),
      database.db.$count(deviceAccounts, eq(deviceAccounts.accountId, accountId)),
      database.db.$count(pairingRequests, eq(pairingRequests.accountId, accountId)),
    ]);
    const before = await counts();
    const account = eq(accounts.id, accountId);
    expect(await database.db.select({ admission: accounts.admission }).from(accounts).where(account))
      .toEqual([{ admission: 'admitted' }]);
    await database.db.update(accounts).set({ admission: 'waiting' }).where(account);
    try {
      const denied = await confirm();
      expect(denied.statusCode, denied.body).toBe(403);
      expect(denied.json()).toMatchObject({ code: 'E_ACCOUNT_INACTIVE' });
      expect(await counts()).toEqual(before);
    } finally {
      await database.db.update(accounts).set({ admission: 'admitted' }).where(account);
    }
    // A refused confirmation still consumes the code.
    expect((await confirm()).json().code).toBe('E_PAIR_CODE_INVALID');
  });

  it('R05 withholds the pairing email when the account is now waiting', async () => {
    const attempt = await startPairing();
    const account = eq(accounts.id, accountId);
    await database.db.update(accounts).set({ admission: 'waiting' }).where(account);
    try {
      const identified = await app.inject({
        method: 'POST', url: '/api/pair/identify',
        payload: { pair_code: attempt.pairCode, code_verifier: attempt.verifier },
      });
      expect(identified.statusCode).toBe(403);
      expect(identified.json()).not.toHaveProperty('email');
    } finally {
      await database.db.update(accounts).set({ admission: 'admitted' }).where(account);
    }
  });

  it('keeps the next device waiting even when the only device left is not active', async () => {
    await revokeAllDevices();
    const first = await activate('Desk PC');
    expect(first.status).toBe('active');

    const second = await confirmPairing('Laptop');
    expect(second.status).toBe('pending');

    // The old rule asked "is any device active". With A active and B pending, revoking A made the
    // next machine active on the spot, so the approval step could be skipped by revoking first.
    await database.db
      .update(devices)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(eq(devices.id, first.deviceId));

    const third = await confirmPairing('Tablet');
    expect(third.status).toBe('pending');
  });

  it('refuses to pair a machine for an account that was suspended after sign-in', async () => {
    await revokeAllDevices();
    const attempt = await startPairing();
    const key = newDeviceKey();

    // The session predates the suspension and is still valid, so the pair route has to check.
    await database.db.update(accounts).set({ status: 'suspended' }).where(eq(accounts.id, accountId));

    try {
      const confirmed = await app.inject({
        method: 'POST',
        url: '/api/pair/confirm',
        payload: {
          pair_code: attempt.pairCode,
          code_verifier: attempt.verifier,
          public_key: key.publicKeyBase64,
          key_alg: 'ed25519',
          device: { name: 'Suspended PC', host: 'TEST-PC', os: 'Windows' },
        },
      });
      expect(confirmed.statusCode, confirmed.body).toBe(403);
      expect(confirmed.json()).toMatchObject({ code: 'E_ACCOUNT_INACTIVE' });
    } finally {
      await database.db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));
    }
  });
});

describe('P2 agent channel authentication', () => {
  function authenticate(
    port: number,
    deviceId: string,
    signingKeyPem: string,
  ): Promise<{ ok: boolean; closeCode?: number }> {
    return new Promise((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
      let settled = false;
      const done = (result: { ok: boolean; closeCode?: number }) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };
      socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as {
          type: string;
          payload: { nonce?: string };
        };
        if (message.type === 'challenge') {
          const signature = sign(
            null,
            Buffer.from(message.payload.nonce!, 'utf8'),
            signingKeyPem,
          ).toString('base64');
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
          socket.close();
          done({ ok: true });
        }
      });
      socket.on('close', (code) => done({ ok: false, closeCode: code }));
      socket.on('error', () => done({ ok: false }));
    });
  }

  it('D05 D10 accepts the Windows stop controls in the shared protocol', () => {
    const source = readFileSync(new URL('../../../packages/protocol/StopMessages.cs', import.meta.url), 'utf8');
    const names = [...source.matchAll(/const string \w+ = "(\w+)"/g)].map(match => match[1]!);
    expect(names).toEqual(['pause', 'revoke', 'stop_ack']);
    for (const type of names) MessageSchema.parse(JSON.parse(envelope(type, {})));
  });

  it.each(['pause', 'revoke'] as const)('D05 D10 %s cancels pending calls and waits for the matching acknowledgement', async action => {
    await revokeAllDevices();
    const device = await activate('Stop PC');
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const { socket, authed } = await connectAndAuth((server.address() as AddressInfo).port, device.deviceId, device.key.privateKeyPem);
      expect(await authed).toBe(true);
      const started = Promise.withResolvers<string>();
      const cancelled: string[] = [];
      let acknowledged = false;
      socket.on('message', raw => {
        const message = JSON.parse(raw.toString());
        if (message.type === 'request') started.resolve(message.id);
        if (message.type === 'cancel') cancelled.push(message.payload.request_id);
        if (message.type === action) {
          socket.send(envelope('stop_ack', {}));
          setTimeout(() => {
            acknowledged = true;
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ ...JSON.parse(envelope('stop_ack', {})), id: message.id }));
            }
          }, 80);
        }
      });
      const running = channel.request(device.deviceId, {
        accountId, tool: 'fs_read', args: { path: 'notes.txt' }, actionId: randomUUID(), scopes: ['devices.read'],
      }).catch(error => error.code);
      const id = await started.promise;
      const proof = action === 'revoke' ? await passkey.confirm(app, sessionCookie, 'device.revoke', device.deviceId) : '';
      const stop = await app.inject({ method: 'POST',
        url: action === 'pause' ? '/api/pause' : '/api/devices/' + device.deviceId + '/revoke',
        headers: { cookie: sessionCookie, 'x-regency-step-up': proof },
        payload: action === 'pause' ? { paused: true } : undefined,
      });
      expect(stop.statusCode, stop.body).toBe(200);
      expect(acknowledged).toBe(true);
      expect(cancelled).toEqual([id]);
      expect(await running).toBe('E_CANCELLED');
      if (action === 'pause') {
        await expect(channel.request(device.deviceId, {
          accountId, tool: 'fs_read', args: {}, actionId: randomUUID(), scopes: ['devices.read'],
        })).rejects.toBeDefined();
        const resume = (token: string) => app.inject({ method: 'POST', url: '/api/pause',
          headers: { cookie: sessionCookie, 'x-regency-step-up': token }, payload: { paused: false } });
        expect((await resume('')).statusCode).toBe(428);
        const token = await passkey.confirm(app, sessionCookie, 'account.resume');
        expect((await resume(token)).statusCode).toBe(200);
        expect((await resume(token)).statusCode).toBe(428);
      }
    } finally {
      await database.db.update(accounts).set({ pausedAt: null }).where(eq(accounts.id, accountId));
      channel.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('D10 bounds a silent revoke and keeps the device revoked without claiming success', async () => {
    await revokeAllDevices();
    const device = await activate('Silent PC');
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const { authed } = await connectAndAuth((server.address() as AddressInfo).port, device.deviceId, device.key.privateKeyPem);
      expect(await authed).toBe(true);
      const proof = await passkey.confirm(app, sessionCookie, 'device.revoke', device.deviceId);
      const start = performance.now();
      const response = await app.inject({ method: 'POST', url: '/api/devices/' + device.deviceId + '/revoke',
        headers: { cookie: sessionCookie, 'x-regency-step-up': proof } });
      const elapsed = performance.now() - start;
      console.info('D10 silent revoke ms', Math.round(elapsed));
      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe('E_STOP_UNCONFIRMED');
      expect(elapsed).toBeLessThan(3500);
      expect(channel.isConnected(device.deviceId)).toBe(false);
      const [row] = await database.db.select().from(devices).where(eq(devices.id, device.deviceId));
      expect(row!.status).toBe('revoked');
    } finally {
      channel.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  function openSocket(port: number): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
      socket.on('open', () => resolve(socket));
      socket.on('error', reject);
    });
  }

  function envelope(type: string, payload: unknown): string {
    return JSON.stringify({
      v: PROTOCOL_VERSION,
      id: randomUUID(),
      type,
      ts: new Date().toISOString(),
      nonce: randomBytes(16).toString('base64url'),
      payload,
    });
  }

  it('closes a socket that talks before it authenticates', async () => {
    await revokeAllDevices();
    const paired = await activate('Chatty PC');

    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const socket = await openSocket(port);
      const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));
      // A heartbeat before auth used to keep the socket alive forever without a key.
      socket.send(envelope('heartbeat', { seq: 1 }));
      expect(await closed).toBe(4401);
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(paired.status).toBe('active');
  });

  it('refuses a device whose account is suspended', async () => {
    await revokeAllDevices();
    const paired = await activate('Suspended PC');

    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    await database.db.update(accounts).set({ status: 'suspended' }).where(eq(accounts.id, accountId));

    try {
      const result = await authenticate(port, paired.deviceId, paired.key.privateKeyPem);
      expect(result.ok).toBe(false);
      expect(result.closeCode).toBe(4401);
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await database.db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, accountId));
    }
  });

  it('tells a device waiting for approval to keep asking, not that it was refused', async () => {
    await revokeAllDevices();

    // The first machine was approved; the second waits for the dashboard. Before this,
    // the waiting machine was closed with 4401, which the agent reads as "you are no longer
    // linked" - so it stopped, and the approval that came later reached nobody.
    const first = await activate('First PC');
    expect(first.status).toBe('active');
    const second = await confirmPairing('Second PC');
    expect(second.status).toBe('pending');

    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const waiting = await authenticate(port, second.deviceId, second.key.privateKeyPem);
      expect(waiting.ok).toBe(false);
      expect(waiting.closeCode).toBe(4402);

      const approved = await app.inject({
        method: 'POST',
        url: `/api/devices/${second.deviceId}/approve`,
        headers: { cookie: sessionCookie, 'x-regency-step-up': await passkey.confirm(app, sessionCookie, 'device.add', second.deviceId) },
      });
      expect(approved.statusCode, approved.body).toBe(200);

      const connected = await authenticate(port, second.deviceId, second.key.privateKeyPem);
      expect(connected.ok).toBe(true);
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  /** Connect, and answer the challenge as soon as it arrives (handlers attach before open). */
  function connectAndAuth(
    port: number,
    deviceId: string,
    keyPem: string,
  ): Promise<{ socket: WebSocket; closed: Promise<number>; authed: Promise<boolean> }> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/agent-ws`);
      const closed = new Promise<number>((done) => socket.on('close', (code) => done(code)));
      const authed = new Promise<boolean>((done) => {
        socket.on('message', (raw) => {
          const message = JSON.parse(raw.toString()) as {
            type: string;
            payload: { nonce?: string };
          };
          if (message.type === 'challenge') {
            const signature = sign(
              null,
              Buffer.from(message.payload.nonce!, 'utf8'),
              keyPem,
            ).toString('base64');
            socket.send(envelope('auth', { device_id: deviceId, signature }));
          }
          if (message.type === 'auth_ok') {
            done(true);
          }
        });
      });
      socket.on('open', () => resolve({ socket, closed, authed }));
      socket.on('error', reject);
    });
  }

  it('replaces an earlier socket for the same device instead of shadowing it', async () => {
    await revokeAllDevices();
    const paired = await activate('Two Tabs PC');

    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const first = await connectAndAuth(port, paired.deviceId, paired.key.privateKeyPem);
      expect(await first.authed).toBe(true);

      const second = await connectAndAuth(port, paired.deviceId, paired.key.privateKeyPem);
      expect(await second.authed).toBe(true);

      // The first socket is closed by the server, not left running as a shadow of the device.
      expect(await first.closed).toBe(4409);
      second.socket.close();
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('accepts the paired key and refuses a signature from any other key', async () => {
    await revokeAllDevices();
    const paired = await activate('Channel PC');
    expect(paired.status).toBe('active');

    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const accepted = await authenticate(port, paired.deviceId, paired.key.privateKeyPem);
      expect(accepted.ok).toBe(true);

      const impostor = newDeviceKey();
      const refused = await authenticate(port, paired.deviceId, impostor.privateKeyPem);
      expect(refused.ok).toBe(false);
      expect(refused.closeCode).toBe(4401);
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('P4 a code the dashboard hands out', () => {
  it('R11 identification creates nothing and two confirmations produce exactly one pending device', async () => {
    await revokeAllDevices();
    const counts = () => Promise.all([
      database.db.$count(devices, eq(devices.accountId, accountId)),
      database.db.$count(deviceAccounts, eq(deviceAccounts.accountId, accountId)),
      database.db.$count(pairingRequests, eq(pairingRequests.accountId, accountId)),
    ]);
    const before = await counts();
    const issued = await app.inject({
      method: 'POST', url: '/api/pair/codes', headers: { cookie: sessionCookie }, payload: {},
    });
    expect(issued.statusCode).toBe(201);
    const { code, expires_in } = issued.json();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(expires_in).toBe(600);
    const pair_code = code.toLowerCase();
    const stored = await peekPairCode(normalizePairCode(code), null);
    expect(stored?.email).toMatch(/^v[12]:/);
    expect(stored?.email).not.toContain(ACCOUNT_EMAIL);
    const identify = () => app.inject({ method: 'POST', url: '/api/pair/identify', payload: { pair_code } });
    expect(await counts()).toEqual(before);
    for (let attempt = 0; attempt < 2; attempt++) {
      const identified = await identify();
      expect(identified.statusCode).toBe(200);
      expect.soft(identified.json()).toEqual({ email: ACCOUNT_EMAIL });
    }
    expect(await counts()).toEqual(before);

    const confirm = (key: DeviceKey) => app.inject({
      method: 'POST', url: '/api/pair/confirm', payload: { pair_code, public_key: key.publicKeyBase64 },
    });
    const keys = [newDeviceKey(), newDeviceKey()];
    const results = await Promise.all(keys.map(confirm));
    expect(results.map(r => r.statusCode).sort()).toEqual([201, 400]);
    const winner = results.findIndex(r => r.statusCode === 201);
    const { device_id, status } = results[winner]!.json();
    expect(status).toBe('pending');
    expect.soft(results[winner]!.json().account_email).toBe(ACCOUNT_EMAIL);
    expect(results[1 - winner]!.json().code).toBe('E_PAIR_CODE_INVALID');
    expect((await identify()).json().code).toBe('E_PAIR_CODE_INVALID');
    expect((await confirm(keys[winner]!)).json().code).toBe('E_PAIR_CODE_INVALID');
    expect(await counts()).toEqual(before.map(count => count + 1));
    const [row] = await database.db.select().from(devices).where(eq(devices.id, device_id));
    expect(row?.status).toBe('pending');
    expect(row?.publicKey.toString('base64')).toBe(keys[winner]!.publicKeyBase64);
    expect(await database.db.$count(deviceAccounts, eq(deviceAccounts.deviceId, device_id))).toBe(1);
    expect(await database.db.$count(pairingRequests, eq(pairingRequests.deviceId, device_id))).toBe(1);
  });

  it('R11 retries a short code reserved by another issuer before the write', async () => {
    const store = activePairingStore();
    const issue = store.issue.bind(store);
    let occupied = '';
    const first = vi.spyOn(store, 'issue').mockImplementationOnce(async input => {
      occupied = await issue({ ...input, accountId: 'other', email: 'other@example.test' });
      return issue(input);
    });
    try {
      const code = await issueShortPairCode({ accountId, email: ACCOUNT_EMAIL });
      expect(code).not.toBe(occupied);
      expect(await store.take(occupied, null)).toMatchObject({ accountId: 'other' });
      expect(await store.take(code, null)).toMatchObject({ accountId });
    } finally {
      first.mockRestore();
    }
  });

  it('opens one device and cannot be used twice', async () => {
    const issued = await issueShortPairCode({
      accountId: randomUUID(),
      email: 'code@example.test',
    });
    expect(issued).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(formatPairCode(issued)).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Whatever they typed - lower case, the dash, a trailing space - is the same code.
    const typed = `${formatPairCode(issued).toLowerCase()} `;

    const peeked = await peekPairCode(normalizePairCode(typed), null);
    expect(peeked?.email).toBe('code@example.test');

    const taken = await takePairCode(normalizePairCode(typed), null);
    expect(taken?.email).toBe('code@example.test');
    expect(await takePairCode(normalizePairCode(typed), null)).toBeNull();
  });

  it('leaves a long code exactly as it was issued', () => {
    // A code from the browser flow is 43 characters of base64url and is carried by the machine, not
    // typed: its case and its - and _ are part of it, so normalising it would destroy it.
    const long = 'Zm9vYmFyYmF6cXV1eC1sb25nLV9jb2RlX3dpdGhfY2FzZQ';
    expect(normalizePairCode(long)).toBe(long);
    expect(normalizePairCode('  ' + long + '  ')).toBe(long);
  });

  it('refuses to hand one out to a request with no session', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/pair/codes' });
    expect(response.statusCode).toBe(401);
  });

  it('hands one out to a person signed in the way the dashboard signs in', async () => {
    // The dashboard's session is better-auth's. A route that read the legacy cookie answered 401
    // here, and the 401 case above passed while Add a device was broken in production.
    const response = await app.inject({
      method: 'POST',
      url: '/api/pair/codes',
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode, response.body).toBe(201);

    const body = response.json() as { code: string; expires_in: number };
    expect(body.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(body.expires_in).toBe(600);
  });
});
