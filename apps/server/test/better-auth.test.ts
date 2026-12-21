import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { invitedEmails } from '../src/db/schema.js';
import { hashEmail, isInvitedEmail } from '../src/lib/accounts.js';
import { SESSION_IDLE_SECONDS, authOptions } from '../src/lib/auth.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'better-auth-session-secret-00000000000',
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
});

afterAll(async () => {
  await app.close();
  await database.close();
});

/**
 * D18: better-auth serves /api/auth/*. These prove the bridge works against the real library and
 * the real tables, not that the whole sign-in flow is finished - the pairing flow still runs on
 * the handwritten session until it is moved over, and that is the next step.
 */
describe('better-auth is mounted', () => {
  it('answers the session endpoint with no session instead of failing', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/get-session' });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toBeNull();
  });

  it('serves the protected-resource metadata the MCP client discovers', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource',
    });

    // The plugin serves discovery from its own base path. A 404 here would mean the MCP plugin
    // is not active, which is the thing this test exists to catch.
    expect(response.statusCode, response.body).toBe(200);

    const metadata = response.json() as { resource?: string };
    expect(metadata.resource).toBe(`${config.MCP_BASE_URL}/mcp`);
  });

  it('leaves the handwritten auth routes reachable', async () => {
    const me = await app.inject({ method: 'GET', url: '/api/auth/me' });

    expect(me.statusCode, me.body).toBe(401);
    expect(me.json()).toMatchObject({ code: 'E_UNAUTHENTICATED' });
  });

  it('admits only an address that is on the invitation list', async () => {
    // D13's rule, as the hook will apply it when a user is created.
    const invited = `invited-${Date.now()}@example.test`;
    const stranger = `stranger-${Date.now()}@example.test`;

    expect(await isInvitedEmail(database.db, invited)).toBe(false);

    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(invited) });

    try {
      expect(await isInvitedEmail(database.db, invited)).toBe(true);
      // Case and surrounding spaces are normalised away before the hash is taken.
      expect(await isInvitedEmail(database.db, `  ${invited.toUpperCase()}  `)).toBe(true);
      expect(await isInvitedEmail(database.db, stranger)).toBe(false);
    } finally {
      await database.db.delete(invitedEmails).where(eq(invitedEmails.emailHash, hashEmail(invited)));
    }
  });

  it('expresses D14 as a session that renews on use and dies after a day idle', () => {
    const session = authOptions(config).session as { expiresIn?: number; updateAge?: number };

    // updateAge 0 is what makes the renewal happen on every request rather than once a day.
    expect(session.updateAge).toBe(0);
    expect(session.expiresIn).toBe(SESSION_IDLE_SECONDS);
    expect(SESSION_IDLE_SECONDS).toBe(60 * 60 * 24);
  });
});
