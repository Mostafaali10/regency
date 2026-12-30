import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, like } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, invitedEmails } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'google-signin-secret-0000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

/** What Google would answer, without Google. The routes call the same default implementation. */
function fakeGoogle(identity: { sub: string; email: string; name?: string; email_verified: boolean }) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'fake-access-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) {
      return new Response(JSON.stringify(identity), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  });
  return calls;
}

function cookiePair(setCookie: string | string[] | undefined, name: string): string {
  const list = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const raw of list) {
    const pair = raw.split(';')[0] ?? '';
    if (pair.startsWith(name + '=')) {
      return pair;
    }
  }
  return '';
}

async function startSignIn(): Promise<{ state: string; cookie: string }> {
  const response = await app.inject({ method: 'GET', url: '/api/auth/google' });
  expect(response.statusCode, response.body).toBe(302);
  const location = new URL(response.headers.location as string);
  const state = location.searchParams.get('state') ?? '';
  const cookie = cookiePair(response.headers['set-cookie'], 'oauth_state');
  expect(state).not.toBe('');
  expect(cookie).not.toBe('');
  return { state, cookie };
}

beforeAll(async () => {
  await database.db.delete(invitedEmails).where(like(invitedEmails.emailHash, '%google-signin-%'));
  await database.db.delete(accounts).where(like(accounts.emailHash, '%google-signin-%'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await database.db.delete(invitedEmails).where(like(invitedEmails.emailHash, '%google-signin-%'));
  await database.db.delete(accounts).where(like(accounts.emailHash, '%google-signin-%'));
  await app.close();
  await database.close();
});

describe('Google sign-in, end to end against a fake Google', () => {
  it.each(['member', 'admin-invited'])('R05 signs in a %s and rechecks admission on session reuse', async kind => {
    const email = 'google-signin-' + randomUUID() + '@example.test';
    const emailHash = hashEmail(email);
    if (kind === 'admin-invited') {
      await database.db.insert(invitedEmails).values({ emailHash });
    } else {
      await database.db.insert(accounts).values({ emailHash, email: 'fixture', name: 'Member', admission: 'admitted' });
    }
    fakeGoogle({ sub: randomUUID(), email, email_verified: true });
    const { state, cookie } = await startSignIn();
    const callback = await app.inject({
      method: 'GET', url: '/api/auth/google/callback?code=test&state=' + encodeURIComponent(state),
      headers: { cookie },
    });
    expect(callback.statusCode).toBe(302);
    const session = cookiePair(callback.headers['set-cookie'], 'regency_session');
    const me = () => app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: session } });
    const [member] = await database.db.select().from(accounts).where(eq(accounts.emailHash, emailHash));
    expect(member!.admission).toBe('admitted');
    expect((await me()).json().id).toBe(member!.id);
    await database.db.update(accounts).set({ admission: 'waiting' }).where(eq(accounts.id, member!.id));
    expect((await me()).statusCode).toBe(401);
  });

  it('signs in an invited, verified address and lands on the dashboard with a session', async () => {
    const email = 'google-signin-' + randomUUID() + '@example.test';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
    const calls = fakeGoogle({ sub: 'google-signin-sub-' + randomUUID(), email, name: 'Invited Person', email_verified: true });

    const { state, cookie } = await startSignIn();
    const callback = await app.inject({
      method: 'GET',
      url: '/api/auth/google/callback?code=auth-code&state=' + encodeURIComponent(state),
      headers: { cookie },
    });
    expect(callback.statusCode, callback.body).toBe(302);
    expect(callback.headers.location).toBe('/dashboard');
    // Both Google calls actually happened, through the production implementation.
    expect(calls.some(url => url.startsWith('https://oauth2.googleapis.com/token'))).toBe(true);
    expect(calls.some(url => url.startsWith('https://openidconnect.googleapis.com'))).toBe(true);

    const session = cookiePair(callback.headers['set-cookie'], 'regency_session');
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: session } });
    expect(me.statusCode, me.body).toBe(200);
    expect((JSON.parse(me.body) as { status?: string }).status).toBe('active');
    // The account row is what the sign-in created, and its address is stored sealed.
    const [row] = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.emailHash, hashEmail(email)));
    expect(row, 'no account row for the signed-in address').toBeTruthy();
    expect(row!.email).not.toContain(email);
  });

  it('refuses an address Google has not verified, and creates no session', async () => {
    const email = 'google-signin-unverified-' + randomUUID() + '@example.test';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
    fakeGoogle({ sub: 'google-signin-sub-' + randomUUID(), email, email_verified: false });

    const { state, cookie } = await startSignIn();
    const callback = await app.inject({
      method: 'GET',
      url: '/api/auth/google/callback?code=auth-code&state=' + encodeURIComponent(state),
      headers: { cookie },
    });
    expect(callback.statusCode, callback.body).toBe(403);
    expect((JSON.parse(callback.body) as { code?: string }).code).toBe('E_EMAIL_UNVERIFIED');
    expect(cookiePair(callback.headers['set-cookie'], 'regency_session')).toBe('');
  });

  it('refuses a verified address that was never invited', async () => {
    const email = 'google-signin-stranger-' + randomUUID() + '@example.test';
    fakeGoogle({ sub: 'google-signin-sub-' + randomUUID(), email, email_verified: true });

    const { state, cookie } = await startSignIn();
    const callback = await app.inject({
      method: 'GET',
      url: '/api/auth/google/callback?code=auth-code&state=' + encodeURIComponent(state),
      headers: { cookie },
    });
    expect(callback.statusCode, callback.body).toBe(403);
    expect((JSON.parse(callback.body) as { code?: string }).code).toBe('E_NOT_INVITED');
  });

  it('refuses a callback whose state does not match the cookie it set', async () => {
    fakeGoogle({ sub: 'google-signin-sub-' + randomUUID(), email: 'google-signin-x@example.test', email_verified: true });
    const { cookie } = await startSignIn();
    const callback = await app.inject({
      method: 'GET',
      url: '/api/auth/google/callback?code=auth-code&state=forged',
      headers: { cookie },
    });
    expect(callback.statusCode, callback.body).toBe(400);
    expect((JSON.parse(callback.body) as { code?: string }).code).toBe('E_INVALID_STATE');
  });
});
