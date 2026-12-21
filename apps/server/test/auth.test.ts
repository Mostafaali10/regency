import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, invitedEmails, sessions } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { encryptField } from '../src/lib/field-crypto.js';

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
const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  googleOAuth: {
    exchangeCode: async () => ({ accessToken: 'test-access-token' }),
    getIdentity: async (accessToken: string) => {
      if (accessToken !== 'test-access-token') {
        throw new Error('invalid test access token');
      }
      return {
        sub: 'google-test-user',
        email: 'invited@example.test',
        name: 'Invited Test',
        emailVerified: true,
      };
    },
  },
});

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function emailHash(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('hex');
}

function cookieHeader(setCookie: string | string[] | undefined, name?: string): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = name
    ? values.find((value) => value.startsWith(`${name}=`))
    : values[0];
  return match?.split(';', 1)[0] ?? '';
}

beforeAll(async () => {
  await database.db.delete(invitedEmails);
  await database.db.delete(accounts);
  await database.db.insert(invitedEmails).values({
    emailHash: emailHash('invited@example.test'),
  });
});

afterAll(async () => {
  await database.db.delete(accounts);
  await app.close();
  await database.close();
});

describe('P1 Google sign-in', () => {
  it('creates a hashed session for an invited account', async () => {
    const start = await app.inject({ method: 'GET', url: '/api/auth/google' });
    expect(start.statusCode).toBe(302);

    const location = start.headers.location as string;
    const state = new URL(location).searchParams.get('state');
    expect(state).toBeTruthy();

    const stateCookie = cookieHeader(start.headers['set-cookie'], 'oauth_state');
    expect(stateCookie).toContain('oauth_state=');
    expect(start.headers['set-cookie']?.toString()).toContain('HttpOnly');
    expect(start.headers['set-cookie']?.toString()).toContain('SameSite=Lax');

    const callback = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state!)}`,
      headers: { cookie: stateCookie },
    });

    expect(callback.statusCode, callback.body).toBe(302);
    expect(callback.headers.location).toBe('/dashboard');

    const sessionCookie = cookieHeader(callback.headers['set-cookie'], 'regency_session');
    expect(sessionCookie).toContain('regency_session=');
    expect(callback.headers['set-cookie']?.toString()).toContain('HttpOnly');
    expect(callback.headers['set-cookie']?.toString()).toContain('SameSite=Lax');

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: sessionCookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      id: expect.any(String),
      name: 'Invited Test',
      status: 'active',
    });
    expect(me.json()).not.toHaveProperty('email');
  });

  it('rejects an uninvited Google account', async () => {
    const original = app;
    void original;

    const appWithoutInvite = await buildApp(config, {
      checkDatabase: () => database.ping(),
      database: database.db,
      googleOAuth: {
        exchangeCode: async () => ({ accessToken: 'test-access-token-b' }),
        getIdentity: async () => ({
          sub: 'google-uninvited',
          email: 'outsider@example.test',
          name: 'Outsider',
          emailVerified: true,
        }),
      },
    });

    try {
      const start = await appWithoutInvite.inject({ method: 'GET', url: '/api/auth/google' });
      const location = start.headers.location as string;
      const state = new URL(location).searchParams.get('state')!;
      const callback = await appWithoutInvite.inject({
        method: 'GET',
        url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
        headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
      });
      expect(callback.statusCode, JSON.stringify(callback.json())).toBe(403);
      expect(callback.json()).toEqual({ code: 'E_NOT_INVITED', message: 'This account is not invited.' });
    } finally {
      await appWithoutInvite.close();
    }
  });

  it('rejects a Google account whose address the provider has not verified', async () => {
    const appUnverified = await buildApp(config, {
      checkDatabase: () => database.ping(),
      database: database.db,
      googleOAuth: {
        exchangeCode: async () => ({ accessToken: 'test-access-token-unverified' }),
        getIdentity: async () => ({
          sub: 'google-unverified',
          email: 'invited@example.test',
          name: 'Unverified',
          emailVerified: false,
        }),
      },
    });

    try {
      const start = await appUnverified.inject({ method: 'GET', url: '/api/auth/google' });
      const state = new URL(start.headers.location as string).searchParams.get('state')!;
      const callback = await appUnverified.inject({
        method: 'GET',
        url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
        headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
      });
      expect(callback.statusCode, callback.body).toBe(403);
      expect(callback.json()).toEqual({
        code: 'E_EMAIL_UNVERIFIED',
        message: 'This email address is not verified by the sign-in provider.',
      });
      const cookies = callback.headers['set-cookie']?.toString() ?? '';
      expect(cookies).not.toContain('regency_session=');
    } finally {
      await appUnverified.close();
    }
  });

  it('keeps the account address encrypted at rest', async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);
    expect(row[0].email).not.toBe('invited@example.test');
    expect(row[0].email.startsWith('v1:')).toBe(true);
    // Lookup still works: the hash is derived from the address before encryption.
    expect(row[0].emailHash).toBe(emailHash('invited@example.test'));
  });

  it('reports a second sign-in on the same address as a conflict, not a crash', async () => {
    const appSecondSub = await buildApp(config, {
      checkDatabase: () => database.ping(),
      database: database.db,
      googleOAuth: {
        exchangeCode: async () => ({ accessToken: 'test-access-token-second' }),
        getIdentity: async () => ({
          sub: 'google-second-sub',
          email: 'invited@example.test',
          name: 'Second Sub',
          emailVerified: true,
        }),
      },
    });

    try {
      const start = await appSecondSub.inject({ method: 'GET', url: '/api/auth/google' });
      const state = new URL(start.headers.location as string).searchParams.get('state')!;
      const callback = await appSecondSub.inject({
        method: 'GET',
        url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
        headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
      });
      expect(callback.statusCode, callback.body).toBe(409);
      expect(callback.json()).toEqual({
        code: 'E_EMAIL_IN_USE',
        message: 'This email address is already attached to another sign-in.',
      });
    } finally {
      await appSecondSub.close();
    }
  });

  it('rejects a callback with no matching state', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/google/callback?code=test-code&state=wrong',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ code: 'E_INVALID_STATE', message: 'Sign-in state is invalid.' });
  });

  it('sign-out revokes only the caller session', async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);

    const existing = await database.db
      .select()
      .from(sessions)
      .where(eq(sessions.accountId, row[0].id))
      .limit(1);
    expect(existing).toHaveLength(1);

    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest();
    await database.db.insert(sessions).values({
      accountId: row[0].id,
      tokenHash,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      lastUsedAt: new Date(),
    });

    const otherAccount = await database.db
      .insert(accounts)
      .values({
        googleSub: 'google-other-account',
        email: encryptField('other@example.test', config.EMAIL_ENCRYPTION_KEY),
        emailHash: emailHash('other@example.test'),
        name: 'Other Account',
        status: 'active',
      })
      .returning();
    const otherToken = randomBytes(32).toString('base64url');
    await database.db.insert(sessions).values({
      accountId: otherAccount[0].id,
      tokenHash: createHash('sha256').update(otherToken).digest(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      lastUsedAt: new Date(),
    });

    const signOut = await app.inject({
      method: 'POST',
      url: '/api/auth/signout',
      headers: { cookie: `regency_session=${token}` },
    });
    expect(signOut.statusCode).toBe(204);

    const active = await database.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.accountId, row[0].id), isNull(sessions.revokedAt)));
    expect(active).toHaveLength(1);

    const otherActive = await database.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.accountId, otherAccount[0].id), isNull(sessions.revokedAt)));
    expect(otherActive).toHaveLength(1);
  });

  it('uses Secure and __Host session cookies in production', async () => {
    const productionConfig = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: process.env.DATABASE_URL,
      SESSION_SECRET: 'test-production-session-secret-000000000',
      EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      PUBLIC_BASE_URL: 'https://regency.example.test',
      MCP_BASE_URL: 'https://regency.example.test',
      LOG_LEVEL: 'silent',
    });
    const productionApp = await buildApp(productionConfig, {
      checkDatabase: () => database.ping(),
      database: database.db,
      googleOAuth: {
        exchangeCode: async () => ({ accessToken: 'production-token' }),
        getIdentity: async () => ({
          sub: 'google-test-user',
          email: 'invited@example.test',
          name: 'Production Test',
          emailVerified: true,
        }),
      },
    });

    try {
      const start = await productionApp.inject({
        method: 'GET',
        url: '/api/auth/google',
      });
      const state = new URL(start.headers.location as string).searchParams.get('state')!;
      const callback = await productionApp.inject({
        method: 'GET',
        url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
        headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
      });
      expect(callback.statusCode, callback.body).toBe(302);
      const setCookie = callback.headers['set-cookie']?.toString() ?? '';
      expect(setCookie).toContain('__Host-regency_session=');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
    } finally {
      await productionApp.close();
    }
  });

  it('revoke-all revokes all sessions for the caller account', async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);

    const token = randomBytes(32).toString('base64url');
    await database.db.insert(sessions).values({
      accountId: row[0].id,
      tokenHash: createHash('sha256').update(token).digest(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      lastUsedAt: new Date(),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/revoke-all',
      headers: { cookie: `regency_session=${token}` },
    });
    expect(response.statusCode).toBe(204);

    const active = await database.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.accountId, row[0].id), isNull(sessions.revokedAt)));
    expect(active).toHaveLength(0);

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `regency_session=${token}` },
    });
    expect(me.statusCode).toBe(401);
  });

  it('renews the session window and the cookie while it is in use', async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);

    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest();
    await database.db.insert(sessions).values({
      accountId: row[0].id,
      tokenHash,
      // An hour from now: valid, but nowhere near the thirty-day window.
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      lastUsedAt: new Date(),
    });

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `regency_session=${token}` },
    });
    expect(me.statusCode, me.body).toBe(200);
    // The browser is told to keep it for another thirty days, not for the hour that was left.
    expect(me.headers['set-cookie']?.toString()).toContain('Max-Age=2592000');

    const renewed = await database.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.accountId, row[0].id), eq(sessions.tokenHash, tokenHash)))
      .limit(1);
    expect(renewed).toHaveLength(1);
    expect(renewed[0].expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
  });

  it("leaves the account's other sessions alone when it signs in again", async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);

    const before = await database.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.accountId, row[0].id), isNull(sessions.revokedAt)));
    expect(before.length).toBeGreaterThan(0);

    const start = await app.inject({ method: 'GET', url: '/api/auth/google' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const callback = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
    });
    expect(callback.statusCode, callback.body).toBe(302);

    const after = await database.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.accountId, row[0].id), isNull(sessions.revokedAt)));
    // A new session, not a replacement: the dashboard and a second device can both be open.
    expect(after.length).toBe(before.length + 1);
  });

  it('refuses a suspended account and does not quietly reactivate it', async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);
    await database.db
      .update(accounts)
      .set({ status: 'suspended' })
      .where(eq(accounts.id, row[0].id));

    const start = await app.inject({ method: 'GET', url: '/api/auth/google' });
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const callback = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: cookieHeader(start.headers['set-cookie'], 'oauth_state') },
    });
    expect(callback.statusCode, callback.body).toBe(403);
    expect(callback.json()).toEqual({
      code: 'E_ACCOUNT_INACTIVE',
      message: 'This account is not active.',
    });
    const cookies = callback.headers['set-cookie']?.toString() ?? '';
    expect(cookies).not.toContain('regency_session=');

    const after = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, row[0].id))
      .limit(1);
    expect(after[0].status).toBe('suspended');

    // leave the fixture as the other tests expect it
    await database.db.update(accounts).set({ status: 'active' }).where(eq(accounts.id, row[0].id));
  });

  it('rejects idle-expired and absolute-expired sessions', async () => {
    const row = await database.db
      .select()
      .from(accounts)
      .where(eq(accounts.googleSub, 'google-test-user'))
      .limit(1);
    expect(row).toHaveLength(1);

    const idleToken = randomBytes(32).toString('base64url');
    await database.db.insert(sessions).values({
      accountId: row[0].id,
      tokenHash: createHash('sha256').update(idleToken).digest(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      lastUsedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });

    const idle = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `regency_session=${idleToken}` },
    });
    expect(idle.statusCode).toBe(401);

    const absoluteToken = randomBytes(32).toString('base64url');
    await database.db.insert(sessions).values({
      accountId: row[0].id,
      tokenHash: createHash('sha256').update(absoluteToken).digest(),
      expiresAt: new Date(Date.now() - 1000),
      lastUsedAt: new Date(),
    });

    const absolute = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `regency_session=${absoluteToken}` },
    });
    expect(absolute.statusCode).toBe(401);
  });
});
