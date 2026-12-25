import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { like } from 'drizzle-orm';
import { createDb } from '../src/db/client.js';
import { accounts, auditEvents, sessions } from '../src/db/schema.js';
import { decryptField, encryptField, envelopeKeyId, type KeyRing } from '../src/lib/field-crypto.js';
import { hashEmail } from '../src/lib/accounts.js';
import { isUnsealedIp, openIp, sealIp } from '../src/lib/ip.js';
import { countUnsealed, sealStoredIps } from '../src/lib/seal-ips.js';
import { loadConfig } from '../src/lib/config.js';

const K1 = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const K2 = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';
const ring1: KeyRing = { current: { id: 'k1', key: K1 }, previous: [] };
const ring2: KeyRing = { current: { id: 'k2', key: K2 }, previous: [{ id: 'k1', key: K1 }] };

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'e09-ip-sealing-secret-00000000000',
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

afterAll(async () => {
  await database.db.delete(accounts).where(like(accounts.emailHash, 'ipseal-%'));
  await database.close();
});

describe('E09: an address is sealed where it is stored', () => {
  it('stores an envelope, not the address, and opens it back with the ring', () => {
    const sealed = sealIp('203.0.113.9', ring1)!;
    expect(sealed).not.toContain('203.0.113.9');
    expect(envelopeKeyId(sealed)).toBe('k1');
    expect(isUnsealedIp(sealed)).toBe(false);
    expect(openIp(sealed, ring1)).toBe('203.0.113.9');
    // A rotation keeps the old key in the ring, so an address sealed yesterday still opens.
    expect(openIp(sealed, ring2)).toBe('203.0.113.9');
  });

  it('leaves nothing to seal when there was no address, and reads a bare one back as itself', () => {
    expect(sealIp(null, ring1)).toBeNull();
    expect(sealIp('', ring1)).toBeNull();
    expect(openIp(null, ring1)).toBeNull();
    // A row written before this change is still readable rather than reported as missing.
    expect(isUnsealedIp('203.0.113.9')).toBe(true);
    expect(openIp('203.0.113.9', ring1)).toBe('203.0.113.9');
  });

  it('seals the rows that were already stored, and a second run finds nothing left', async () => {
    const email = 'ipseal-' + Date.now() + '@example.test';
    const [account] = await database.db
      .insert(accounts)
      .values({
        googleSub: 'google-ipseal-' + randomBytes(8).toString('hex'),
        email: encryptField(email, config.keyRing),
        emailHash: hashEmail(email),
        name: 'Seal Person',
        status: 'active',
      })
      .returning({ id: accounts.id });

    await database.db.insert(sessions).values({
      accountId: account!.id,
      tokenHash: randomBytes(32),
      ua: 'test',
      ip: '198.51.100.7',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await database.db.insert(auditEvents).values({
      accountId: account!.id,
      actor: 'user',
      action: 'ip.seal.test',
      subjectType: 'account',
      subjectId: account!.id,
      ip: '198.51.100.7',
      meta: {},
    });

    const before = await countUnsealed(database.db);
    expect(before).toBeGreaterThanOrEqual(2);

    const first = await sealStoredIps(database.db, config.keyRing);
    expect(first.sealed).toBeGreaterThanOrEqual(2);
    expect(await countUnsealed(database.db)).toBe(0);

    // What the server would have written is what is stored: an envelope the ring opens.
    const [sessionRow] = await database.db.select({ ip: sessions.ip }).from(sessions).where(like(sessions.ua, 'test'));
    const [auditRow] = await database.db.select({ ip: auditEvents.ip }).from(auditEvents).where(like(auditEvents.action, 'ip.seal.test'));
    expect(sessionRow!.ip).not.toBe('198.51.100.7');
    expect(auditRow!.ip).not.toBe('198.51.100.7');
    expect(openIp(sessionRow!.ip, config.keyRing)).toBe('198.51.100.7');
    expect(openIp(auditRow!.ip, config.keyRing)).toBe('198.51.100.7');

    const second = await sealStoredIps(database.db, config.keyRing);
    expect(second.sealed).toBe(0);
    expect(second.remaining).toBe(0);
  });

  it('opens nothing rather than guessing when the ring has lost the key', () => {
    const sealed = sealIp('198.51.100.8', ring1)!;
    expect(openIp(sealed, { current: { id: 'k2', key: K2 }, previous: [] })).toBeNull();
    // And the value itself is not readable from the envelope either.
    expect(decryptField(encryptField('198.51.100.8', ring1), ring1)).toBe('198.51.100.8');
  });
});
