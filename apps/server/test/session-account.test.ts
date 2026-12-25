import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db/client.js';
import { accounts } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';
import { accountForUser } from '../src/lib/session-account.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'session-account-secret-0000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);

afterAll(async () => {
  await database.close();
});

/**
 * D18 joins two identities: better-auth's user row and this product's account row. These prove
 * the join, including the case that matters most in practice - an account that already owns
 * devices before better-auth existed keeps them when its owner signs in through it.
 */
describe('the account behind a better-auth user', () => {
  it('creates one account per user, once, with the address encrypted', async () => {
    const authUserId = `test-user-${Date.now()}`;
    const email = `someone-${Date.now()}@example.test`;

    const created = await accountForUser(database.db, config, { id: authUserId, email, name: 'Someone' });

    expect(created.authUserId).toBe(authUserId);
    expect(created.emailHash).toBe(hashEmail(email));
    // The address is stored as ciphertext, never as the address itself.
    expect(created.email).not.toContain(email);
    expect(created.email.startsWith('v2:k1:')).toBe(true);

    const again = await accountForUser(database.db, config, { id: authUserId, email, name: 'Someone' });
    expect(again.id).toBe(created.id);

    const rows = await database.db.select().from(accounts).where(eq(accounts.authUserId, authUserId));
    expect(rows).toHaveLength(1);

    await database.db.delete(accounts).where(eq(accounts.authUserId, authUserId));
  });

  it('adopts an account that already exists for the same address', async () => {
    const email = `legacy-${Date.now()}@example.test`;
    const legacy = await database.db
      .insert(accounts)
      .values({
        googleSub: `google-${Date.now()}`,
        email: 'v1:not-really-used-here',
        emailHash: hashEmail(email),
        name: 'Legacy Owner',
      })
      .returning();

    const legacyId = legacy[0]!.id;
    const authUserId = `test-user-${Date.now()}-legacy`;

    try {
      const adopted = await accountForUser(database.db, config, { id: authUserId, email });

      // Same row, same id: the devices hanging off it still belong to this person.
      expect(adopted.id).toBe(legacyId);
      expect(adopted.authUserId).toBe(authUserId);
    } finally {
      await database.db.delete(accounts).where(eq(accounts.id, legacyId));
    }
  });
});
