import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createClient } from 'redis';

/**
 * Where a pairing code waits for the app to come back.
 *
 * A code lives for ten minutes. There are two ways one gets issued, and they prove different
 * things:
 *
 *  - The browser flow: the app starts a sign-in, Google comes back, and the code carries a PKCE
 *    challenge. Redeeming it proves the same app that started the sign-in is the one asking, and
 *    the code never leaves the machine (the browser carries it to the app's loopback listener).
 *  - The dashboard flow: a signed-in person asks the website for a code and reads it off the
 *    screen to the machine. There is no PKCE pair to check, because there is no loopback listener
 *    to carry a verifier to, so `codeChallenge` is null and the code itself is the proof. It is
 *    short enough to retype, which is the whole point, and it is single-use, rate-limited and
 *    expires in ten minutes.
 *
 * Either way the code can only ever produce a device row. It never becomes a session cookie.
 *
 * Two implementations, one contract. Memory is the default and is correct for a single process; the
 * plan puts this state in Redis (2.3), so a deployment that runs more than one process sets
 * REDIS_URL and gets the same behaviour shared between them. The contract test runs the same
 * assertions against both, because "it works in memory" is not evidence about Redis.
 */
export type PairEntry = {
  accountId: string;
  email: string;
  /** null when the code was issued by a signed-in session and there is no verifier to check. */
  codeChallenge: string | null;
  expiresAt: number;
};

export type IssueInput = {
  accountId: string;
  email: string;
  codeChallenge: string | null;
  /** A caller-chosen code. Omitted means 32 random bytes. */
  code?: string;
  now?: number;
};

export interface PairingStore {
  issue(input: IssueInput): Promise<string>;
  peek(code: string, verifier: string | null, now?: number): Promise<PairEntry | null>;
  take(code: string, verifier: string | null, now?: number): Promise<PairEntry | null>;
  /** Tests only: forget every code this store holds. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

export class PairCodeCollision extends Error {}

const TTL_MS = 10 * 60 * 1000;
/** Bounded so a script cannot grow the store without limit. */
const MAX_ENTRIES = 1000;

export function verifyCodeChallenge(verifier: string, challenge: string): boolean {
  const computed = createHash('sha256').update(verifier).digest('base64url');
  const supplied = Buffer.from(computed);
  const wanted = Buffer.from(challenge);
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

/** True when this entry can be redeemed with the verifier the caller supplied. */
function challengeMatches(entry: PairEntry, verifier: string | null): boolean {
  if (entry.codeChallenge === null) {
    return true;
  }
  return verifier !== null && verifyCodeChallenge(verifier, entry.codeChallenge);
}

export class MemoryPairingStore implements PairingStore {
  private readonly codes = new Map<string, PairEntry>();

  private sweep(now: number): void {
    for (const [code, entry] of this.codes) {
      if (entry.expiresAt <= now) {
        this.codes.delete(code);
      }
    }
  }

  async issue(input: IssueInput): Promise<string> {
    const now = input.now ?? Date.now();
    this.sweep(now);
    if (this.codes.size >= MAX_ENTRIES) {
      throw new Error('pairing code store is full');
    }
    const code = input.code ?? randomBytes(32).toString('base64url');
    if (this.codes.has(code)) throw new PairCodeCollision();
    this.codes.set(code, {
      accountId: input.accountId,
      email: input.email,
      codeChallenge: input.codeChallenge,
      expiresAt: now + TTL_MS,
    });
    return code;
  }

  async peek(code: string, verifier: string | null, now = Date.now()): Promise<PairEntry | null> {
    const entry = this.codes.get(code);
    if (!entry || entry.expiresAt <= now) {
      return null;
    }
    if (!challengeMatches(entry, verifier)) {
      return null;
    }
    return entry;
  }

  async take(code: string, verifier: string | null, now = Date.now()): Promise<PairEntry | null> {
    const entry = await this.peek(code, verifier, now);
    if (!entry) {
      return null;
    }
    // The code may have expired and been reserved again while peek was pending.
    if (this.codes.get(code) !== entry) return null;
    return this.codes.delete(code) ? entry : null;
  }

  async reset(): Promise<void> {
    this.codes.clear();
  }

  async close(): Promise<void> {
    this.codes.clear();
  }
}

/**
 * The slice of the Redis client this store uses.
 *
 * Narrow on purpose: the library's client type is generic over modules and RESP versions, and
 * pinning it here would tie the store to whichever client version happened to be installed.
 */
export type RedisCommands = {
  set(key: string, value: string, options: { condition: 'NX'; expiration: { type: 'PX'; value: number } }): Promise<string | null>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<number>;
  get(key: string): Promise<string | null>;
  del(keys: string | string[]): Promise<number>;
  incr(key: string): Promise<number>;
  pExpire(key: string, milliseconds: number): Promise<unknown>;
  scanIterator(options: { MATCH: string; COUNT: number }): AsyncIterable<string | string[]>;
  quit(): Promise<unknown>;
};

export class RedisPairingStore implements PairingStore {
  constructor(private readonly client: RedisCommands) {}

  private static key(code: string): string {
    return `regency:pair:${code}`;
  }

  async issue(input: IssueInput): Promise<string> {
    const now = input.now ?? Date.now();
    const code = input.code ?? randomBytes(32).toString('base64url');
    const entry: PairEntry = {
      accountId: input.accountId,
      email: input.email,
      codeChallenge: input.codeChallenge,
      expiresAt: now + TTL_MS,
    };
    // The expiry lives in Redis as well as in the value: a code that is never looked up still goes.
    const reserved = await this.client.set(RedisPairingStore.key(code), JSON.stringify(entry), {
      condition: 'NX', expiration: { type: 'PX', value: TTL_MS },
    });
    if (reserved === null) throw new PairCodeCollision();
    return code;
  }

  async peek(code: string, verifier: string | null, now = Date.now()): Promise<PairEntry | null> {
    const raw = await this.client.get(RedisPairingStore.key(code));
    if (!raw) {
      return null;
    }
    const entry = JSON.parse(raw) as PairEntry;
    if (entry.expiresAt <= now) {
      return null;
    }
    if (!challengeMatches(entry, verifier)) {
      return null;
    }
    return entry;
  }

  async take(code: string, verifier: string | null, now = Date.now()): Promise<PairEntry | null> {
    const entry = await this.peek(code, verifier, now);
    if (!entry) {
      return null;
    }
    // Redis 7: consume only the exact reservation that passed the verifier check.
    const removed = await this.client.eval(
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
      { keys: [RedisPairingStore.key(code)], arguments: [JSON.stringify(entry)] },
    );
    return removed === 1 ? entry : null;
  }

  async reset(): Promise<void> {
    for await (const keys of this.client.scanIterator({ MATCH: 'regency:pair:*', COUNT: 100 })) {
      const list = Array.isArray(keys) ? keys : [keys];
      if (list.length > 0) {
        await this.client.del(list);
      }
    }
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}

/** Redis when the deployment has one, memory otherwise. */
export async function createPairingStore(redisUrl?: string): Promise<PairingStore> {
  if (!redisUrl) {
    return new MemoryPairingStore();
  }
  // connect() is not part of RedisCommands: the store only needs commands, the factory connects.
  const connecting = createClient({ url: redisUrl });
  // A connection error must not crash the process: pairing is a ten-minute window, and the routes
  // answer with an invalid-code error rather than a dead server.
  connecting.on('error', () => undefined);
  await connecting.connect();
  return new RedisPairingStore(connecting as unknown as RedisCommands);
}
