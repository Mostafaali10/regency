import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails } from '../src/db/schema.js';
import { authUser } from '../src/db/auth-schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e04-session-secret-00000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

afterAll(async () => {
  await app.close();
  await database.close();
});

function cookieHeader(setCookie: string | string[] | undefined, name: string): string {
  const list = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const raw of list) {
    const pair = raw.split(';')[0] ?? '';
    if (pair.startsWith(name + '=')) {
      return pair;
    }
  }
  return '';
}

type Tenant = { cookie: string; accountId: string; deviceId: string };

/** One account with one device and one grant: what a real person has after pairing. */
async function tenant(label: string): Promise<Tenant> {
  const email = 'e04-' + label + '-' + Date.now() + '@example.test';
  const password = 'e04-password-123456';
  await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
  await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    payload: { email, password, name: label },
  });
  const signIn = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: { email, password },
  });
  expect(signIn.statusCode, signIn.body).toBe(200);
  const cookie = cookieHeader(signIn.headers['set-cookie'], 'better-auth.session_token');
  expect(cookie, 'no session cookie for ' + label).not.toBe('');

  const [user] = await database.db
    .select({ id: authUser.id })
    .from(authUser)
    .where(eq(authUser.email, email))
    .limit(1);
  expect(user?.id, 'no auth user for ' + label).toBeTruthy();

  // The session is better-auth's; the account row the product routes read hangs off the same user.
  const [account] = await database.db
    .insert(accounts)
    .values({
      googleSub: 'google-e04-' + randomUUID(),
      email: 'not-read-here',
      emailHash: hashEmail(email),
      name: label,
      status: 'active',
      authUserId: user!.id,
    })
    .returning({ id: accounts.id });

  const deviceId = randomUUID();
  await database.db.insert(devices).values({
    id: deviceId,
    accountId: account!.id,
    name: label + ' laptop',
    keyAlg: 'ed25519',
    publicKey: randomBytes(32),
    status: 'active',
  });
  await database.db.insert(deviceAccounts).values({
    deviceId,
    accountId: account!.id,
    role: 'owner',
    scope: ['devices.control'],
  });

  return { cookie, accountId: account!.id, deviceId };
}

describe('E04: one account never reaches another account', () => {
  it('lists only its own device, and answers 404 for everything of the other account', async () => {
    const a = await tenant('alpha');
    const b = await tenant('beta');

    const list = await app.inject({ method: 'GET', url: '/api/devices', headers: { cookie: a.cookie } });
    expect(list.statusCode, list.body).toBe(200);
    const rows = JSON.parse(list.body) as { id: string }[];
    expect(rows.map(row => row.id)).toContain(a.deviceId);
    expect(rows.map(row => row.id)).not.toContain(b.deviceId);

    // A 404, never a 403: a 403 would confirm the other device exists.
    const read = await app.inject({
      method: 'POST',
      url: '/api/devices/' + b.deviceId + '/read',
      headers: { cookie: a.cookie, origin: config.PUBLIC_BASE_URL },
      payload: { path: 'notes.txt' },
    });
    expect(read.statusCode, read.body).toBe(404);

    const scopes = await app.inject({
      method: 'PUT',
      url: '/api/devices/' + b.deviceId + '/scopes',
      headers: { cookie: a.cookie, origin: config.PUBLIC_BASE_URL },
      payload: { scopes: ['devices.control'] },
    });
    expect(scopes.statusCode, scopes.body).toBe(404);

    const revoke = await app.inject({
      method: 'POST',
      url: '/api/devices/' + b.deviceId + '/revoke',
      headers: { cookie: a.cookie, origin: config.PUBLIC_BASE_URL },
    });
    expect(revoke.statusCode, revoke.body).toBe(404);

    const passkey = await app.inject({
      method: 'DELETE',
      url: '/api/passkeys/' + randomUUID(),
      headers: { cookie: a.cookie, origin: config.PUBLIC_BASE_URL },
    });
    expect(passkey.statusCode, passkey.body).toBe(404);
  });
});
