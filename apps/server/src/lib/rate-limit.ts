import type { RedisCommands } from './pairing-store.js';
import { increment } from './metrics.js';

/**
 * A small fixed-window rate limiter for the endpoints that start an outbound flow.
 *
 * The window lives in this process by default, which is correct while one process serves the beta.
 * When the deployment has Redis, the counter moves there instead: two processes each counting to
 * the limit separately is the same as doubling it, and the endpoints this protects are the
 * unauthenticated ones that make Google do work.
 */
export type RateLimiter = {
  check(key: string, now?: number): Promise<boolean>;
  reset(): void;
};

/** Where the counts live. */
export type RateLimitStore = {
  hit(namespace: string, key: string, windowMs: number, max: number, now: number): Promise<boolean>;
};

type Window = { count: number; resetAt: number };

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, Window>();

  async hit(namespace: string, key: string, windowMs: number, max: number, now: number): Promise<boolean> {
    const composite = `${namespace}\u0000${key}`;
    const entry = this.windows.get(composite);
    if (!entry || entry.resetAt <= now) {
      this.windows.set(composite, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (entry.count >= max) {
      return false;
    }
    entry.count += 1;
    return true;
  }

  /** Tests only. */
  clear(): void {
    this.windows.clear();
  }
}

export class RedisRateLimitStore implements RateLimitStore {
  constructor(private readonly client: RedisCommands) {}

  async hit(namespace: string, key: string, windowMs: number, max: number): Promise<boolean> {
    const composite = `regency:rl:${namespace}:${key}`;
    // INCR, and the expiry is set only on the first hit: the window starts when the first request
    // arrives, and a later request inside it never extends it.
    const count = await this.client.incr(composite);
    if (count === 1) {
      await this.client.pExpire(composite, windowMs);
    }
    return count <= max;
  }
}

let shared: RateLimitStore | null = null;

/** Install the deployment's store. `null` puts every limiter back on its own memory window. */
export function setRateLimitStore(store: RateLimitStore | null): void {
  shared = store;
}

/**
 * Every limiter this process created. Test-only surface: a suite that pairs several machines
 * legitimately spends the same budget a real attacker would, and the alternative was raising the
 * production limit to make tests pass.
 */
const created = new Set<RateLimiter>();

/** Clear every limiter's window. Tests call this between cases; production never does. */
export function resetAllRateLimiters(): void {
  for (const limiter of created) {
    limiter.reset();
  }
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  /** Namespaces the counter when a shared store holds several limiters. */
  name?: string;
}): RateLimiter {
  const namespace = options.name ?? `limit:${options.max}:${options.windowMs}`;
  const local = new MemoryRateLimitStore();

  const limiter: RateLimiter = {
    async check(key: string, now = Date.now()): Promise<boolean> {
      const store = shared ?? local;
      const allowed = await store.hit(namespace, key, options.windowMs, options.max, now);
      if (!allowed) {
        increment('regency_rate_limit_refusals_total', { namespace });
      }
      return allowed;
    },
    reset(): void {
      local.clear();
    },
  };

  created.add(limiter);
  return limiter;
}
