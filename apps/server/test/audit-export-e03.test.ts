import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { invitedEmails } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e03-session-secret-00000000000000',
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

describe('E03: the audit export is a write, and it says whether it is complete', () => {
  it('is no longer reachable with a GET, and a POST still asks for the passkey', async () => {
    const email = 'e03-' + Date.now() + '@example.test';
    const password = 'e03-password-123456';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: { email, password, name: 'Export Test' },
    });
    expect([200, 422], signUp.body).toContain(signUp.statusCode);
    const signIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      payload: { email, password },
    });
    expect(signIn.statusCode, signIn.body).toBe(200);
    const cookie = cookieHeader(signIn.headers['set-cookie'], 'better-auth.session_token');
    expect(cookie).not.toBe('');

    // A link, a prefetch or an <img> can issue a GET. None of them may hand over the trail.
    const got = await app.inject({ method: 'GET', url: '/api/audit/export', headers: { cookie } });
    expect(got.statusCode).toBe(404);

    // The POST reaches the route, and the passkey gate still stands in front of it.
    const posted = await app.inject({
      method: 'POST',
      url: '/api/audit/export',
      headers: { cookie, origin: config.PUBLIC_BASE_URL },
    });
    expect([403, 428], posted.body).toContain(posted.statusCode);
  });
});
