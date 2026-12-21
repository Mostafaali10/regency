/**
 * A small fixed-window rate limiter for the endpoints that start an outbound flow.
 *
 * In memory on purpose: the beta runs one process, and a shared store is a P6 decision that
 * belongs with the rest of the hardening. The point here is that an unauthenticated endpoint
 * which makes Google do work is not left completely open.
 */
export type RateLimiter = {
  check(key: string, now?: number): boolean;
  reset(): void;
};

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
}): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return {
    check(key: string, now = Date.now()): boolean {
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        hits.set(key, { count: 1, resetAt: now + options.windowMs });
        return true;
      }
      if (entry.count >= options.max) {
        return false;
      }
      entry.count += 1;
      return true;
    },
    reset(): void {
      hits.clear();
    },
  };
}
