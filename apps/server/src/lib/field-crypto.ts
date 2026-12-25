import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Field-level encryption for the one value we must be able to read back: the account email.
 *
 * AES-256-GCM, a fresh 12-byte IV per value, and a key from the configured ring. The stored form
 * carries its own version and the id of the key that sealed it, which is what makes rotation
 * possible without a stop-the-world migration: a new key becomes current for writes while the old
 * one stays in the ring for reads, and a sweep re-seals rows in the background.
 *
 * Lookups never use this: the accounts table keeps `email_hash` for that, so encryption cannot
 * break a query. The IV is random, so encrypting the same address twice produces two different
 * ciphertexts, which is the point.
 */
export type FieldKey = { id: string; key: string };
export type KeyRing = { current: FieldKey; previous: readonly FieldKey[] };

/** Rows written before the envelope carried a key id are read with this key. */
const LEGACY_VERSION = 'v1';
const VERSION = 'v2';

function keyBuffer(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('encryption key must be 32 bytes');
  }
  return key;
}

function seal(plaintext: string, keyBase64: string): { iv: string; tag: string; data: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuffer(keyBase64), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    data: ciphertext.toString('base64url'),
  };
}

function open(iv: string, tag: string, data: string, keyBase64: string): string {
  const decipher = createDecipheriv('aes-256-gcm', keyBuffer(keyBase64), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

export function encryptField(plaintext: string, ring: KeyRing): string {
  const { iv, tag, data } = seal(plaintext, ring.current.key);
  return [VERSION, ring.current.id, iv, tag, data].join(':');
}

export function decryptField(value: string, ring: KeyRing): string {
  const parts = value.split(':');
  if (parts[0] === LEGACY_VERSION && parts.length === 4) {
    const [, iv, tag, data] = parts;
    if (!iv || !tag || !data) throw new Error('unsupported field ciphertext');
    for (const candidate of [ring.current, ...ring.previous]) {
      try {
        return open(iv, tag, data, candidate.key);
      } catch {
        continue;
      }
    }
    throw new Error('no key in the ring opens this ciphertext');
  }
  if (parts[0] === VERSION && parts.length === 5) {
    const [, keyId, iv, tag, data] = parts;
    if (!keyId || !iv || !tag || !data) throw new Error('unsupported field ciphertext');
    const key = [ring.current, ...ring.previous].find(entry => entry.id === keyId);
    if (!key) throw new Error(`no key with id ${keyId} in the ring`);
    return open(iv, tag, data, key.key);
  }
  throw new Error('unsupported field ciphertext');
}

/** The id of the key that sealed a stored value, or null for a legacy row. */
export function envelopeKeyId(value: string): string | null {
  const parts = value.split(':');
  if (parts[0] === VERSION && parts.length === 5) return parts[1] ?? null;
  return null;
}
