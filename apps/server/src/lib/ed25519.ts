import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/**
 * Ed25519 public keys on the wire are the raw 32 bytes the device generates, not a certificate.
 * Node's verify wants a KeyObject, so the raw key is wrapped in the fixed SPKI header that says
 * "this is an Ed25519 public key" - the same 12 bytes every time.
 */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export const ED25519_PUBLIC_KEY_BYTES = 32;

export function isEd25519PublicKey(raw: Buffer): boolean {
  return raw.length === ED25519_PUBLIC_KEY_BYTES;
}

export function toPublicKeyObject(raw: Buffer): KeyObject {
  if (!isEd25519PublicKey(raw)) {
    throw new Error('not an Ed25519 public key');
  }
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

/**
 * Verify a device signature over the challenge nonce.
 *
 * The message is the nonce exactly as it was sent (its UTF-8 bytes). Anything else - a re-encoded
 * nonce, a signature over a hash - must fail, so the agent signs the string it received.
 */
export function verifyDeviceSignature(
  rawPublicKey: Buffer,
  message: string,
  signature: Buffer,
): boolean {
  try {
    return verify(null, Buffer.from(message, 'utf8'), toPublicKeyObject(rawPublicKey), signature);
  } catch {
    return false;
  }
}
