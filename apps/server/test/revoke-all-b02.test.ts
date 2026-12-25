import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { invitedEmails } from '../src/db/schema.js';
import { authSession, authUser } from '../src/db/auth-schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'b02-session-secret-000000000000000',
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

/** Every route that asks for a session. Revocation has to reach all of them, not the first. */
const protectedRoutes = ['/api/me', '/api/devices', '/api/passkeys', '/api/pause', '/api/audit'] as const;

describe('B02: sign out everywhere ends the sessions that actually exist', () => {
  it('ends both better-auth sessions, and every protected route refuses both afterwards', async () => {
    const email = 'b02-' + Date.now() + '@example.test';
    const password = 'b02-password-123456';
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
    expect(first).not.toBe(second);

    for (const url of protectedRoutes) {
      expect((await app.inject({ method: 'GET', url, headers: { cookie: first } })).statusCode, url).toBe(200);
      expect((await app.inject({ method: 'GET', url, headers: { cookie: second } })).statusCode, url).toBe(200);
    }

    // The dashboard session is enough to ask for it: the person clicking this is on the dashboard.
    const revoked = await app.inject({
      method: 'POST',
      url: '/api/auth/revoke-all',
      headers: { cookie: first },
    });
    expect([200, 204], revoked.body).toContain(revoked.statusCode);

    for (const url of protectedRoutes) {
      expect((await app.inject({ method: 'GET', url, headers: { cookie: first } })).statusCode, url).toBe(401);
      expect((await app.inject({ method: 'GET', url, headers: { cookie: second } })).statusCode, url).toBe(401);
    }

    // The rows are gone, not merely refused for one cookie: a session left in the table is a
    // session that comes back the moment anything reads it directly.
    const [user] = await database.db
      .select({ id: authUser.id })
      .from(authUser)
      .where(eq(authUser.email, email))
      .limit(1);
    expect(user?.id, 'no auth user for the test account').toBeTruthy();
    const left = await database.db.select().from(authSession).where(eq(authSession.userId, user!.id));
    expect(left).toHaveLength(0);
  });
});
