import { createCipheriv, randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { accounts } from '../src/db/schema.js';
import { decryptField, encryptField, envelopeKeyId, type KeyRing } from '../src/lib/field-crypto.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const K1 = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const K2 = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';
const ring1: KeyRing = { current: { id: 'k1', key: K1 }, previous: [] };
const ring2: KeyRing = { current: { id: 'k2', key: K2 }, previous: [{ id: 'k1', key: K1 }] };

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e06-keyring-secret-0000000000000',
  EMAIL_ENCRYPTION_KEY: K2,
  EMAIL_ENCRYPTION_KEY_ID: 'k2',
  EMAIL_ENCRYPTION_KEYS: 'k1:' + K1,
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});
const database = createDb(config.DATABASE_URL);

async function clearOwnRows(): Promise<void> {
  await database.db.delete(accounts).where(like(accounts.emailHash, 'ring-%'));
}

afterAll(async () => {
  await clearOwnRows();
  await database.close();
});

function legacyV1(plaintext: string, keyBase64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(':');
}

describe('E06b: the envelope names its key, so rotation does not need a code change', () => {
  it('seals with the current key and still opens once the key changes', () => {
    const sealed = encryptField('someone@example.test', ring1);
    expect(sealed.startsWith('v2:k1:')).toBe(true);
    expect(envelopeKeyId(sealed)).toBe('k1');
    expect(sealed).not.toContain('someone@example.test');

    // k2 is current now, and k1 stayed in the ring, so old rows still open.
    expect(decryptField(sealed, ring2)).toBe('someone@example.test');
    expect(decryptField(legacyV1('legacy@example.test', K1), ring2)).toBe('legacy@example.test');
    // A key that is not in the ring is refused rather than guessed at.
    expect(() => decryptField(sealed, { current: { id: 'k2', key: K2 }, previous: [] })).toThrow(/no key with id k1/);
  });

  it('builds the ring from the environment and seals new rows under the current key', async () => {
    expect(config.keyRing.current.id).toBe('k2');
    expect(config.keyRing.previous.map(entry => entry.id)).toEqual(['k1']);

    const email = 'ring-' + Date.now() + '@example.test';
    await database.db.insert(accounts).values({
      googleSub: 'google-ring-' + randomBytes(8).toString('hex'),
      email: encryptField(email, config.keyRing),
      emailHash: hashEmail(email),
      name: 'Ring Person',
      status: 'active',
    });
    const [row] = await database.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.emailHash, hashEmail(email)));
    expect(envelopeKeyId(row!.email)).toBe('k2');
    expect(decryptField(row!.email, config.keyRing)).toBe(email);
  });
});
