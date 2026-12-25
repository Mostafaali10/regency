import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { accounts, invitedEmails } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import type { KeyRing } from '../src/lib/field-crypto.js';
import { inviteEmail, listInvites } from '../src/lib/invites.js';
import { loadConfig } from '../src/lib/config.js';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';
const RING: KeyRing = { current: { id: 'k1', key: KEY }, previous: [{ id: 'k2', key: OTHER }] };
const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e07-session-secret-0000000000000',
  EMAIL_ENCRYPTION_KEY: KEY,
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});
const database = createDb(config.DATABASE_URL);

async function clearOwnRows(): Promise<void> {
  await database.db.delete(invitedEmails).where(like(invitedEmails.emailHash, '%invite-%'));
  await database.db.delete(invitedEmails).where(like(invitedEmails.emailHash, 'legacy-%'));
  await database.db.delete(accounts).where(like(accounts.emailHash, 'invite-%'));
}

beforeAll(async () => {
  await clearOwnRows();
});

afterAll(async () => {
  await clearOwnRows();
  await database.close();
});

describe('E07: the invite list can be read back', () => {
  it('stores the address encrypted, answers the list, and says who has signed up', async () => {
    const email = 'invite-' + Date.now() + '@example.test';

    expect(await inviteEmail(database.db, email, RING)).toBe('invited');
    expect(await inviteEmail(database.db, email.toUpperCase(), RING)).toBe('already');

    const before = await listInvites(database.db, RING);
    const row = before.find(entry => entry.email === email);
    expect(row, 'the invited address is not listed').toBeTruthy();
    expect(row!.signedUp).toBe(false);

    const [stored] = await database.db
      .select({ encrypted: invitedEmails.emailEncrypted })
      .from(invitedEmails)
      .where(eq(invitedEmails.emailHash, hashEmail(email)));
    expect(stored!.encrypted).toBeTruthy();
    expect(stored!.encrypted).not.toContain(email);

    await database.db.insert(accounts).values({
      googleSub: 'google-e07-' + randomUUID(),
      email: 'not-read-here',
      emailHash: hashEmail(email),
      name: 'Invited Person',
      status: 'active',
    });
    const after = await listInvites(database.db, RING);
    expect(after.find(entry => entry.email === email)!.signedUp).toBe(true);

    const legacy = 'legacy-' + Date.now() + '@example.test';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(legacy) }).onConflictDoNothing();
    const withLegacy = await listInvites(database.db, RING);
    expect(withLegacy.some(entry => entry.email === null)).toBe(true);
  });
});
