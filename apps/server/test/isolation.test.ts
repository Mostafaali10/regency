/**
 * The isolation gate (tests/isolation/README.md).
 *
 * Two real accounts, each with a real device. Every path from B to A's device must fail the same
 * way it fails for a device id that never existed: the same status, the same body, the same
 * WebSocket close code. A 403 anywhere here is a failure, because it confirms the id is real.
 *
 * The earlier 404 test in pairing.test.ts asked for a random UUID, which proves the route 404s for
 * a missing id and nothing about ownership: it would have passed with the account filter deleted.
 * This suite is the version with both accounts present.
 */
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION } from '@regency/protocol';
import { authenticator } from './authenticator.js';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, auditEvents, devices, invitedEmails } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { resetAllRateLimiters } from '../src/lib/rate-limit.js';
import { attachAgentChannel } from '../src/ws/channel.js';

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

type Who = 'a' | 'b';

const IDENTITIES: Record<Who, { email: string; sub: string; name: string }> = {
  a: { email: 'isolation-a@example.test', sub: 'google-isolation-a', name: 'Account A' },
  b: { email: 'isolation-b@example.test', sub: 'google-isolation-b', name: 'Account B' },
};

const database = createDb(config.DATABASE_URL);

const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  googleOAuth: {
    // The code names the person, so one stub serves both accounts and each sign-in lands on the
    // account its code names.
    exchangeCode: async (code: string) => {
      if (!(code in IDENTITIES)) {
        throw new Error(`unknown test code ${code}`);
      }
      return { accessToken: code };
    },
    getIdentity: async (accessToken: string) => {
      const who = IDENTITIES[accessToken as Who];
      if (!who) {
        throw new Error(`unknown test token ${accessToken}`);
      }
      return { sub: who.sub, email: who.email, name: who.name, emailVerified: true };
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
 * Sign in as one of the two accounts through better-auth (D18).
 *
 * The device routes read better-auth's session now, so this produces that session rather than the
 * handwritten one. The account row is created by the first authenticated call, which is what the
 * device list does here.
 */
async function signIn(who: Who): Promise<string> {
  const { email, name } = IDENTITIES[who];
  const password = `isolation-password-${who}-123456`;

  const signUp = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email, password, name },
  });
  // 422 when an earlier run in the shared database already created this user.
  expect([200, 422], signUp.body).toContain(signUp.statusCode);

  const signedIn = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email, password },
  });
  expect(signedIn.statusCode, signedIn.body).toBe(200);

  const cookie = cookieHeader(signedIn.headers['set-cookie'], 'better-auth.session_token');
  expect(cookie, 'no better-auth session cookie').not.toBe('');

  const listed = await app.inject({ method: 'GET', url: '/api/devices', headers: { cookie } });
  expect(listed.statusCode, listed.body).toBe(200);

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

/** Pair a machine for one account, through the same in-app flow the agent uses. */
async function pairDevice(who: Who, name: string): Promise<{ deviceId: string; key: DeviceKey }> {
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

  const state = new URL(start.headers.location as string).searchParams.get('state');
  const callback = await app.inject({
    method: 'GET',
    url: `/api/auth/google/callback?code=${who}&state=${encodeURIComponent(state!)}`,
    headers: { cookie: cookieHeader(start.headers['set-cookie'], 'pair_state') },
  });
  expect(callback.statusCode, callback.body).toBe(302);

  const back = new URL(callback.headers.location as string);
  const pairCode = back.searchParams.get('pair_code');
  expect(pairCode).toBeTruthy();

  const key = newDeviceKey();
  const confirmed = await app.inject({
    method: 'POST',
    url: '/api/pair/confirm',
    payload: {
      pair_code: pairCode,
      code_verifier: verifier,
      public_key: key.publicKeyBase64,
      key_alg: 'ed25519',
      device: { name, host: 'ISO-PC', os: 'Windows', agent_version: '0.1.0' },
    },
  });
  expect(confirmed.statusCode, confirmed.body).toBe(201);
  const created = confirmed.json() as { device_id: string; account_email: string };
  expect(created.account_email).toBe(IDENTITIES[who].email);

  return { deviceId: created.device_id, key };
}

let cookieA = '';
let cookieB = '';
let accountA = '';
let accountB = '';
let deviceA = '';
let keyA: DeviceKey = newDeviceKey();

beforeEach(() => {
  resetAllRateLimiters();
});

beforeAll(async () => {
  for (const who of ['a', 'b'] as const) {
    await database.db
      .insert(invitedEmails)
      .values({ emailHash: emailHash(IDENTITIES[who].email) })
      .onConflictDoNothing();
  }

  cookieA = await signIn('a');
  cookieB = await signIn('b');

  const rows = await database.db.select({ id: accounts.id, emailHash: accounts.emailHash }).from(accounts);
  accountA = rows.find((row) => row.emailHash === emailHash(IDENTITIES.a.email))!.id;
  accountB = rows.find((row) => row.emailHash === emailHash(IDENTITIES.b.email))!.id;

  const paired = await pairDevice('a', 'A-Studio-PC');
  deviceA = paired.deviceId;
  keyA = paired.key;
  const owner = authenticator();
  await owner.enrol(database.db, accountA);
  const proof = await owner.confirm(app, cookieA, 'device.add', deviceA);
  const approval = await app.inject({ method: 'POST', url: '/api/devices/' + deviceA + '/approve',
    headers: { cookie: cookieA, 'x-regency-step-up': proof } });
  expect(approval.statusCode, approval.body).toBe(200);
});

afterAll(async () => {
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(IDENTITIES.a.email)));
  await database.db.delete(accounts).where(eq(accounts.emailHash, emailHash(IDENTITIES.b.email)));
  await app.close();
  await database.close();
});

describe('isolation: REST', () => {
  it('D02 keeps owner notifications and passkeys private across accounts', async () => {
    await database.db.insert(auditEvents).values({
      accountId: accountA, actor: 'user', action: 'passkey.added', subjectType: 'account', subjectId: accountA,
    });
    const notices = (cookie: string) => app.inject({
      method: 'GET', url: '/api/passkeys/notifications', headers: { cookie },
    });
    expect((await notices(cookieA)).json()).toContainEqual(expect.objectContaining({ action: 'passkey.added' }));
    expect((await notices(cookieB)).json()).toEqual([]);
    const keys = await app.inject({ method: 'GET', url: '/api/passkeys', headers: { cookie: cookieA } });
    const remove = (id: string) => app.inject({
      method: 'DELETE', url: '/api/passkeys/' + id, headers: { cookie: cookieB },
    });
    const foreign = await remove(keys.json()[0].id);
    const missing = await remove(randomUUID());
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(missing.body);
  });

  it('never lists another account\'s device', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { cookie: cookieB },
    });
    expect(list.statusCode, list.body).toBe(200);
    const rows = list.json() as { id: string }[];
    expect(rows.some((row) => row.id === deviceA)).toBe(false);
  });

  it('still shows A its own device, so B\'s empty list is about ownership', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { cookie: cookieA },
    });
    expect(list.statusCode, list.body).toBe(200);
    const rows = list.json() as { id: string }[];
    expect(rows.some((row) => row.id === deviceA)).toBe(true);
  });

  it('answers 404 for another account\'s device, byte for byte as for a device that never existed', async () => {
    const real = await app.inject({
      method: 'POST',
      url: `/api/devices/${deviceA}/revoke`,
      headers: { cookie: cookieB },
    });
    const missing = await app.inject({
      method: 'POST',
      url: `/api/devices/${randomUUID()}/revoke`,
      headers: { cookie: cookieB },
    });

    expect(real.statusCode).toBe(404);
    // A 403 here would confirm the id exists and turn the endpoint into an enumeration oracle.
    expect(real.statusCode).not.toBe(403);
    expect(missing.statusCode).toBe(404);
    expect(real.body).toBe(missing.body);
  });

  it('answers the same 404 for approve as for revoke', async () => {
    const real = await app.inject({
      method: 'POST',
      url: `/api/devices/${deviceA}/approve`,
      headers: { cookie: cookieB },
    });
    const missing = await app.inject({
      method: 'POST',
      url: `/api/devices/${randomUUID()}/approve`,
      headers: { cookie: cookieB },
    });

    expect(real.statusCode).toBe(404);
    expect(real.body).toBe(missing.body);
  });

  it('wrote nothing: A\'s device is still active and still belongs only to A', async () => {
    const rows = await database.db
      .select({ id: devices.id, accountId: devices.accountId, status: devices.status, revokedAt: devices.revokedAt })
      .from(devices)
      .where(eq(devices.id, deviceA));

    expect(rows).toHaveLength(1);
    expect(rows[0]!.accountId).toBe(accountA);
    expect(rows[0]!.accountId).not.toBe(accountB);
    expect(rows[0]!.status).toBe('active');
    expect(rows[0]!.revokedAt).toBeNull();
  });
});

describe('isolation: agent channel', () => {
  function attempt(
    port: number,
    deviceId: string,
    keyPem: string,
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
        const message = JSON.parse(raw.toString()) as { type: string; payload: { nonce?: string } };
        if (message.type === 'challenge') {
          const signature = sign(null, Buffer.from(message.payload.nonce!, 'utf8'), keyPem).toString('base64');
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

  it('refuses B claiming A\'s device id, with the same close code as an id that never existed', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const stranger = newDeviceKey();

      // B knows A's device id but signs with its own key. The key that verifies is the one on the
      // row, so this cannot pass; the close code must not tell B that the id was real.
      const realId = await attempt(port, deviceA, stranger.privateKeyPem);
      const missingId = await attempt(port, randomUUID(), stranger.privateKeyPem);

      expect(realId.ok).toBe(false);
      expect(missingId.ok).toBe(false);
      expect(realId.closeCode).toBe(missingId.closeCode);
      expect(realId.closeCode).toBe(4401);
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('still lets the owner in, so the refusal above is about ownership and not about the flow', async () => {
    const server = createServer();
    const channel = attachAgentChannel(server, { log: app.log, database: database.db });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const owner = await attempt(port, deviceA, keyA.privateKeyPem);
      expect(owner.ok).toBe(true);
    } finally {
      channel.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
