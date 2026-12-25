import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createClient } from 'redis';
import {
  MemoryRateLimitStore,
  RedisRateLimitStore,
  createRateLimiter,
  setRateLimitStore,
  type RateLimitStore,
} from '../src/lib/rate-limit.js';

/**
 * The same assertions against both stores.
 *
 * A limiter that only ever counted in one process is not evidence for a deployment with two, so the
 * Redis half runs in CI against a real server and is skipped only when there is none.
 */
function contract(label: string, make: () => Promise<RateLimitStore>, skip: boolean) {
  describe.skipIf(skip)(`rate limit store: ${label}`, () => {
    it('allows up to the limit and then refuses inside the window', async () => {
      const store = await make();
      const namespace = 'test-' + randomUUID();
      const now = 1_000_000;
      for (let i = 0; i < 3; i += 1) {
        expect(await store.hit(namespace, 'caller', 60_000, 3, now)).toBe(true);
      }
      expect(await store.hit(namespace, 'caller', 60_000, 3, now)).toBe(false);
      // A different caller has its own budget.
      expect(await store.hit(namespace, 'other', 60_000, 3, now)).toBe(true);
    });

    it('starts again once the window has passed', async () => {
      const store = await make();
      const namespace = 'test-' + randomUUID();
      // Real elapsed time, because a Redis window expires on Redis's clock and cannot be told
      // what time it is. The window here is short enough to keep the suite quick.
      expect(await store.hit(namespace, 'caller', 250, 1, Date.now())).toBe(true);
      expect(await store.hit(namespace, 'caller', 250, 1, Date.now())).toBe(false);
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(await store.hit(namespace, 'caller', 250, 1, Date.now())).toBe(true);
    });
  });
}

contract('memory', async () => new MemoryRateLimitStore(), false);

const redisUrl = process.env.REDIS_URL;
contract(
  'redis',
  async () => {
    const client = createClient({ url: redisUrl });
    client.on('error', () => undefined);
    await client.connect();
    return new RedisRateLimitStore(client as never);
  },
  !redisUrl,
);

describe('the limiter uses the installed store', () => {
  afterAll(() => setRateLimitStore(null));

  it('counts through the shared store when one is installed', async () => {
    const hits: string[] = [];
    setRateLimitStore({
      async hit(namespace, key) {
        hits.push(`${namespace}:${key}`);
        return true;
      },
    });
    const limiter = createRateLimiter({ name: 'unit', windowMs: 1_000, max: 1 });
    expect(await limiter.check('1.2.3.4')).toBe(true);
    expect(hits).toEqual(['unit:1.2.3.4']);
  });
});
