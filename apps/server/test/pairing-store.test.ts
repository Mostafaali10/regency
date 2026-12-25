import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryPairingStore, createPairingStore, type PairingStore } from '../src/lib/pairing-store.js';

const verifier = 'a-verifier-that-is-long-enough-for-pkce-43-chars';
const challenge = createHash('sha256').update(verifier).digest('base64url');
const wrongVerifier = 'another-verifier-that-is-also-43-characters-long';

/**
 * The same assertions against both stores.
 *
 * Memory is what a single process uses; Redis is what the plan asks for once there is more than
 * one. A store that passes in memory and was never run against Redis is not evidence, so the Redis
 * half runs in CI against a real server and is skipped only when there is none to talk to.
 */
function contract(label: string, make: () => Promise<PairingStore>, skip: boolean) {
  describe.skipIf(skip)(`pairing store: ${label}`, () => {
    let store: PairingStore;

    beforeAll(async () => {
      store = await make();
    });

    afterAll(async () => {
      await store.reset();
      await store.close();
    });

    it('issues a code that only the right verifier opens', async () => {
      const code = await store.issue({ accountId: 'acct-1', email: 'a@example.test', codeChallenge: challenge });
      expect(code.length).toBeGreaterThan(20);
      const entry = await store.peek(code, verifier);
      expect(entry?.email).toBe('a@example.test');
      expect(await store.peek(code, wrongVerifier)).toBeNull();
    });

    it('lets a code be taken exactly once', async () => {
      const code = await store.issue({ accountId: 'acct-2', email: 'b@example.test', codeChallenge: challenge });
      expect(await store.take(code, verifier)).not.toBeNull();
      expect(await store.take(code, verifier)).toBeNull();
    });

    it('refuses a code that has expired', async () => {
      const now = Date.now();
      const code = await store.issue({ accountId: 'acct-3', email: 'c@example.test', codeChallenge: challenge, now });
      const later = now + 11 * 60 * 1000;
      expect(await store.peek(code, verifier, later)).toBeNull();
      expect(await store.take(code, verifier, later)).toBeNull();
    });
  });
}

contract('memory', async () => new MemoryPairingStore(), false);

const redisUrl = process.env.REDIS_URL;
contract('redis', async () => createPairingStore(redisUrl), !redisUrl);

describe('pairing store: no Redis configured', () => {
  it('falls back to memory rather than failing', async () => {
    const store = await createPairingStore(undefined);
    expect(store).toBeInstanceOf(MemoryPairingStore);
    await store.close();
  });
});
