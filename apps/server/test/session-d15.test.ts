import { eq, sql } from 'drizzle-orm';
import { authSession, authUser } from '../src/db/auth-schema.js';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { invitedEmails } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'd15-session-secret-000000000000000',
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

/** One cookie by name, out of the set-cookie header better-auth answers with. */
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

describe('D15: a sign-in does not end the account sessions that already exist', () => {
  it('R07 withholds confirmation and cookie clearing while the old session still works, then retries', async () => {
    const email = 'r07-' + Date.now() + '@example.test';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
    const signedIn = await app.inject({
      method: 'POST', url: '/api/auth/sign-up/email',
      payload: { email, password: 'sign-out-test-password', name: 'Sign out' },
    });
    expect(signedIn.statusCode).toBe(200);
    const cookie = cookieHeader(signedIn.headers['set-cookie'], 'better-auth.session_token');
    const me = () => app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    const signOut = () => app.inject({ method: 'POST', url: '/api/auth/sign-out', headers: { cookie }, payload: {} });
    expect((await me()).statusCode).toBe(200);

    // Simulate a delete that has no effect for this synthetic session only.
    const rule = sql.identifier('r07_' + hashEmail(email).slice(0, 16));
    const [user] = await database.db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, email));
    await database.db.execute(sql`CREATE RULE ${rule} AS ON DELETE TO auth_session
      WHERE OLD.user_id = ${user!.id} DO INSTEAD NOTHING`.inlineParams());
    try {
      const failed = await signOut();
      expect(failed.statusCode).toBe(503);
      expect(failed.json().code).toBe('E_SIGN_OUT_UNCONFIRMED');
      expect(failed.headers['set-cookie']).toBeUndefined();
      expect((await me()).statusCode).toBe(200);
    } finally {
      await database.db.execute(sql`DROP RULE ${rule} ON auth_session`);
    }
    const confirmed = await signOut();
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toMatchObject({ success: true });
    expect(cookieHeader(confirmed.headers['set-cookie'], 'better-auth.session_token')).toBe('better-auth.session_token=');
    expect((await me()).statusCode).toBe(401);
  });

  it('keeps the first session usable after a second sign-in, and sign-out ends only its own', async () => {
    const email = 'd15-' + Date.now() + '@example.test';
    const password = 'd15-password-123456';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });

    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: { email, password, name: 'Two Devices' },
    });
    expect([200, 422], signUp.body).toContain(signUp.statusCode);

    const signIn = async (): Promise<string> => {
      const answer = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        payload: { email, password },
      });
      expect(answer.statusCode, answer.body).toBe(200);
      const cookie = cookieHeader(answer.headers['set-cookie'], 'better-auth.session_token');
      expect(cookie, 'no session cookie').not.toBe('');
      return cookie;
    };

    const first = await signIn();
    const second = await signIn();

    // Both are real sessions, each with its own cookie.
    expect(first).not.toBe(second);

    const whoami = async (cookie: string): Promise<number> => {
      const answer = await app.inject({ method: 'GET', url: '/api/devices', headers: { cookie } });
      return answer.statusCode;
    };

    expect(await whoami(first)).toBe(200);
    expect(await whoami(second)).toBe(200);

    // D15: signing in on the second device left the first one alone.
    expect(await whoami(first)).toBe(200);

    const signOut = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-out',
      headers: { cookie: second },
    });
    expect([200, 204], signOut.body).toContain(signOut.statusCode);

    // Signing out of one ends that one, and only that one: revoke-all is the only
    // sign-out-everywhere, and nothing here is it.
    expect(await whoami(second)).toBe(401);
    expect(await whoami(first)).toBe(200);
    const [user] = await database.db.select().from(authUser).where(eq(authUser.email, email));
    const owned = eq(authSession.userId, user!.id);
    const records = await database.db.select().from(authSession).where(owned);
    expect(records.some(row => Math.abs(row.expiresAt.getTime() - Date.now() - 86400000) < 60000)).toBe(true);
    await database.db.update(authSession).set({ expiresAt: new Date(Date.now() - 1000) }).where(owned);
    expect(await whoami(first)).toBe(401);
  });
});
