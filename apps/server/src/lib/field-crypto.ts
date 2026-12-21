import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Field-level encryption for the one value we must be able to read back: the account email.
 *
 * AES-256-GCM, a fresh 12-byte IV per value, and the key from EMAIL_ENCRYPTION_KEY. The stored
 * form carries its own version so a future algorithm change can decrypt the old rows.
 *
 * Lookups never use this: the accounts table keeps `email_hash` for that, so encryption cannot
 * break a query. The IV is random, so encrypting the same address twice produces two different
 * ciphertexts, which is the point.
 */
const VERSION = 'v1';

function keyBuffer(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('encryption key must be 32 bytes');
  }
  return key;
}

export function encryptField(plaintext: string, keyBase64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuffer(keyBase64), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join(':');
}

export function decryptField(value: string, keyBase64: string): string {
  const parts = value.split(':');
  const [version, ivPart, tagPart, dataPart] = parts;
  if (parts.length !== 4 || version !== VERSION || !ivPart || !tagPart || !dataPart) {
    throw new Error('unsupported field ciphertext');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    keyBuffer(keyBase64),
    Buffer.from(ivPart, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
