import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * One-time pairing codes, held in memory for ten minutes.
 *
 * What a code is: proof that the same app that started the sign-in is the one asking for the
 * device. It never leaves the machine - the browser carries it from our callback to the app's
 * loopback listener - so it is not a pairing secret in the sense the plan forbids (4.8). The
 * human confirmation still happens on the device, and the public key still comes from the app.
 *
 * It is in memory, not in the database, because it lives for ten minutes and nothing about it
 * needs to survive a restart: a restart costs one sign-in. The plan puts pending pairing state
 * in Redis (2.3); when the product runs more than one process this moves there (P6).
 */

export type PairCode = {
  accountId: string;
  email: string;
  codeChallenge: string;
  expiresAt: number;
};

const TTL_MS = 10 * 60 * 1000;
/** Bounded so a script cannot grow this map without limit. */
const MAX_ENTRIES = 1000;

const codes = new Map<string, PairCode>();

function sweep(now: number): void {
  for (const [code, entry] of codes) {
    if (entry.expiresAt <= now) {
      codes.delete(code);
    }
  }
}

export function issuePairCode(input: {
  accountId: string;
  email: string;
  codeChallenge: string;
  now?: number;
}): string {
  const now = input.now ?? Date.now();
  sweep(now);
  if (codes.size >= MAX_ENTRIES) {
    throw new Error('pairing code store is full');
  }
  const code = randomBytes(32).toString('base64url');
  codes.set(code, {
    accountId: input.accountId,
    email: input.email,
    codeChallenge: input.codeChallenge,
    expiresAt: now + TTL_MS,
  });
  return code;
}

export function verifyCodeChallenge(verifier: string, challenge: string): boolean {
  const computed = createHash('sha256').update(verifier).digest('base64url');
  const supplied = Buffer.from(computed);
  const wanted = Buffer.from(challenge);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

/**
 * Look a code up without consuming it. The app needs the account email to show it before the
 * user confirms (plan 4.8 step 3), and that must not cost the code.
 */
export function peekPairCode(
  code: string,
  verifier: string,
  now = Date.now(),
): PairCode | null {
  const entry = codes.get(code);
  if (!entry || entry.expiresAt <= now) {
    return null;
  }
  if (!verifyCodeChallenge(verifier, entry.codeChallenge)) {
    return null;
  }
  return entry;
}

/** Consume a code: one confirm per code, ever. */
export function takePairCode(code: string, verifier: string, now = Date.now()): PairCode | null {
  const entry = peekPairCode(code, verifier, now);
  if (entry) {
    codes.delete(code);
  }
  return entry;
}

/** Tests only: forget every code. */
export function resetPairCodes(): void {
  codes.clear();
}
