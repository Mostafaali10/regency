import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { accounts } from '../src/db/schema.js';
import { loadConfig } from '../src/lib/config.js';
import { decryptField, encryptField } from '../src/lib/field-crypto.js';
import { rotateEmailKey } from '../src/lib/rotate-email-key.js';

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

const database = createDb(config.DATABASE_URL);
const email = `rotate-${randomUUID()}@example.test`;
let accountId = '';

afterAll(async () => {
  // Put the table back under the key every other suite expects, then remove this row.
  await rotateEmailKey(database.db, NEW_KEY, OLD_KEY);
  if (accountId) {
    await database.db.delete(accounts).where(eq(accounts.id, accountId));
  }
  await database.close();
});

beforeAll(async () => {
  // A rotation covers the whole table, so the table has to be readable with the current key. Rows
  // that do not decrypt are residue from an earlier run that died before its cleanup; every suite
  // removes its own accounts, and nothing legitimately survives its file.
  const rows = await database.db.select({ id: accounts.id, email: accounts.email }).from(accounts);
  for (const row of rows) {
    try {
      decryptField(row.email, OLD_KEY);
    } catch {
      await database.db.delete(accounts).where(eq(accounts.id, row.id));
    }
  }
});

describe('email key rotation', () => {
  it('re-encrypts stored addresses so the new key reads them and the old one does not', async () => {
    const inserted = await database.db
      .insert(accounts)
      .values({
        googleSub: `rotate-${randomUUID()}`,
        email: encryptField(email, OLD_KEY),
        emailHash: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        name: 'Rotation Test',
        status: 'active',
      })
      .returning({ id: accounts.id });
    accountId = inserted[0]!.id;

    const result = await rotateEmailKey(database.db, OLD_KEY, NEW_KEY);
    expect(result.rotated).toBeGreaterThanOrEqual(1);
    expect(result.verified).toBe(result.rotated);

    const after = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId));

    expect(decryptField(after[0]!.email, NEW_KEY)).toBe(email);
    // The old key must no longer open it, or the rotation did not happen.
    expect(() => decryptField(after[0]!.email, OLD_KEY)).toThrow();
  });

  it('refuses to rotate with a key that cannot read the rows, and changes nothing', async () => {
    const before = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId));

    const wrongKey = Buffer.alloc(32, 9).toString('base64');

    await expect(rotateEmailKey(database.db, wrongKey, OLD_KEY)).rejects.toThrow();

    const after = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId));

    // Same ciphertext as before: the failed run rolled back rather than half-converting the table.
    expect(after[0]!.email).toBe(before[0]!.email);
    expect(decryptField(after[0]!.email, NEW_KEY)).toBe(email);
  });

  it('refuses when the new key is the current one', async () => {
    await expect(rotateEmailKey(database.db, OLD_KEY, OLD_KEY)).rejects.toThrow(/already in use/);
  });
});
