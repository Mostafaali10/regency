import type { KeyRing } from './field-crypto.js';
import { decryptField, encryptField, envelopeKeyId } from './field-crypto.js';

/**
 * An address, sealed at rest.
 *
 * The plan asks for the IP to be encrypted where it is stored, and both places it is stored
 * (`sessions.ip`, `audit_events.ip`) were plain `inet` columns: queryable, greppable and readable
 * by anyone who reads the table. They are text columns holding the same envelope the account email
 * uses, so the key ring, the rotation sweep and the rule that a missing key is loud all apply.
 *
 * Nothing looks a session or an audit row up by address, so nothing loses a query.
 */
export function sealIp(ip: string | null | undefined, ring: KeyRing): string | null {
  if (!ip) {
    return null;
  }
  return encryptField(ip, ring);
}

/** Return legacy bare addresses unchanged. Missing values and unreadable envelopes return null. */
export function openIp(value: string | null, ring: KeyRing): string | null {
  if (!value) {
    return null;
  }
  if (envelopeKeyId(value) === null && !value.startsWith('v1:')) {
    // Written before this change: a bare address, not an envelope.
    return value;
  }
  try {
    return decryptField(value, ring);
  } catch {
    return null;
  }
}

/** True when the stored value is still a bare address rather than an envelope. */
export function isUnsealedIp(value: string | null): boolean {
  return value !== null && envelopeKeyId(value) === null && !value.startsWith('v1:');
}
