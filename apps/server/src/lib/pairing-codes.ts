import { randomInt } from 'node:crypto';
import {
  MemoryPairingStore,
  type IssueInput,
  type PairEntry,
  type PairingStore,
} from './pairing-store.js';

export { verifyCodeChallenge } from './pairing-store.js';
export type PairCode = PairEntry;

/**
 * The pairing code store the server is using.
 *
 * One process, one store: `buildApp` installs the one the config asks for (Redis when REDIS_URL is
 * set, memory otherwise), and the routes go through this module so a test can swap it without
 * reaching into the app.
 */
let active: PairingStore = new MemoryPairingStore();

export function setPairingStore(store: PairingStore): void {
  active = store;
}

export function activePairingStore(): PairingStore {
  return active;
}

export async function issuePairCode(input: IssueInput): Promise<string> {
  return active.issue(input);
}

export async function peekPairCode(
  code: string,
  verifier: string | null,
  now?: number,
): Promise<PairEntry | null> {
  return active.peek(code, verifier, now);
}

export async function takePairCode(
  code: string,
  verifier: string | null,
  now?: number,
): Promise<PairEntry | null> {
  return active.take(code, verifier, now);
}

/**
 * The alphabet a code a person has to read off a screen and type is drawn from.
 *
 * No I, O, 0 or 1: they are the four characters people get wrong when they copy something by eye,
 * and a pairing code that fails because of a font is a support ticket, not a security control.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SHORT_LENGTH = 8;

function randomShortCode(): string {
  let out = '';
  for (let i = 0; i < SHORT_LENGTH; i += 1) {
    out += ALPHABET[randomInt(ALPHABET.length)];
  }
  return out;
}

/** What the person sees. The dash is presentation only; `normalizePairCode` removes it. */
export function formatPairCode(code: string): string {
  const canonical = normalizePairCode(code);
  return `${canonical.slice(0, 4)}-${canonical.slice(4)}`;
}

/**
 * Whatever they typed, as the store keys it.
 *
 * Only a short code is normalised. A code from the browser flow is 43 characters of base64url and
 * is carried to the app by the machine, never typed: its case and its - and _ are part of it, so
 * upper-casing or stripping it would make every one of those codes unredeemable.
 */
export function normalizePairCode(code: string): string {
  const trimmed = code.trim();
  if (trimmed.length > 16) {
    return trimmed;
  }
  return trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Issue a short code for a signed-in person to read off the dashboard and type on the machine.
 *
 * No PKCE challenge: there is no loopback listener carrying a verifier, so the code itself is the
 * proof. That is why it is short-lived, single-use and rate-limited on both ends.
 */
export async function issueShortPairCode(input: {
  accountId: string;
  email: string;
  now?: number;
}): Promise<string> {
  // Two codes for the same eight characters would let one replace the other. With 32^8
  // possibilities and at most a few live codes this never happens, but "never" is not a guarantee
  // and the check costs one lookup.
  let code = randomShortCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await active.peek(code, null, input.now);
    if (!existing) {
      break;
    }
    code = randomShortCode();
  }
  return active.issue({
    accountId: input.accountId,
    email: input.email,
    codeChallenge: null,
    code,
    now: input.now,
  });
}

/** Tests only: forget every code. */
export async function resetPairCodes(): Promise<void> {
  await active.reset();
}
