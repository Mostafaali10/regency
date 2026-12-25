import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, like, or } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { accounts } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { decryptField, encryptField, envelopeKeyId, type KeyRing } from '../src/lib/field-crypto.js';
import { sweepFieldKeys } from '../src/lib/rotate-email-key.js';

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

// The key every other suite uses, and a second valid 32-byte key to rotate to.
const OLD_KEY = config.EMAIL_ENCRYPTION_KEY;
const NEW_KEY = Buffer.alloc(32, 7).toString('base64');
const oldRing: KeyRing = { current: { id: 'k1', key: OLD_KEY }, previous: [] };
const newRing: KeyRing = { current: { id: 'k2', key: NEW_KEY }, previous: [{ id: 'k1', key: OLD_KEY }] };

const database = createDb(config.DATABASE_URL);

async function clearOwnRows(): Promise<void> {
  await database.db
    .delete(accounts)
    .where(or(like(accounts.emailHash, 'rotate-%'), like(accounts.emailHash, 'unopenable-%')));
}

beforeAll(async () => {
  await clearOwnRows();
});

afterAll(async () => {
  await clearOwnRows();
  await database.close();
});

describe('key rotation', () => {
  it('re-seals an account address and keeps it readable', async () => {
    const email = `rotate-${randomUUID()}@example.test`;
    await database.db.insert(accounts).values({
      googleSub: `google-rotate-${randomUUID()}`,
      email: encryptField(email, oldRing),
      emailHash: email,
      name: 'Rotate Person',
      status: 'active',
    });

    const result = await sweepFieldKeys(database.db, newRing, { batchSize: 500 });
    expect(result.rotated).toBeGreaterThan(0);

    const [row] = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.emailHash, email));
    expect(envelopeKeyId(row!.email)).toBe('k2');
    expect(decryptField(row!.email, newRing)).toBe(email);
    // The old key alone can no longer read the new envelope, which is the point of re-sealing.
    expect(() => decryptField(row!.email, oldRing)).toThrow();
  });

  it('stops rather than skipping a row it cannot open', async () => {
    const email = `unopenable-${randomUUID()}@example.test`;
    const strangerRing: KeyRing = { current: { id: 'k9', key: Buffer.alloc(32, 9).toString('base64') }, previous: [] };
    await database.db.insert(accounts).values({
      googleSub: `google-stranger-${randomUUID()}`,
      email: encryptField(email, strangerRing),
      emailHash: email,
      name: 'Stranger',
      status: 'active',
    });

    await expect(sweepFieldKeys(database.db, newRing)).rejects.toThrow(/no key with id k9/);
  });
});
