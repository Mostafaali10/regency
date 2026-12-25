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
  verifier: string,
  now?: number,
): Promise<PairEntry | null> {
  return active.peek(code, verifier, now);
}

export async function takePairCode(
  code: string,
  verifier: string,
  now?: number,
): Promise<PairEntry | null> {
  return active.take(code, verifier, now);
}

/** Tests only: forget every code. */
export async function resetPairCodes(): Promise<void> {
  await active.reset();
}
