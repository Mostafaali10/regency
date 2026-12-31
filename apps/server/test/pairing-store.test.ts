import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

    it('R11 accepts a short code through 599999 ms and refuses it exactly at 600000 ms', async () => {
      const now = Date.now();
      const input = { accountId: 'owner', email: 'owner@example.test', codeChallenge: null, now };
      const first = await store.issue({ ...input, code: 'ABCD2345' });
      const second = await store.issue({ ...input, code: 'ABCD2346' });
      expect(await store.take(first, null, now + 599999)).toMatchObject({ accountId: 'owner' });
      expect(await store.peek(second, null, now + 599999)).toMatchObject({ expiresAt: now + 600000 });
      expect(await store.peek(second, null, now + 600000)).toBeNull();
      expect(await store.take(second, null, now + 600000)).toBeNull();
    });

    it('R11 gives concurrent consumers one winner', async () => {
      const code = await store.issue({
        accountId: 'winner', email: 'winner@example.test', codeChallenge: null, code: 'CDEF4567',
      });
      const results = await Promise.all([store.take(code, null), store.take(code, null)]);
      expect(results.filter(Boolean)).toEqual([expect.objectContaining({ accountId: 'winner' })]);
      expect(await store.peek(code, null)).toBeNull();
    });

    it('R11 only one issuer can reserve the same live short code', async () => {
      const code = 'BCDE3456';
      const issue = (accountId: string) => store.issue({
        accountId, email: accountId + '@example.test', codeChallenge: null, code,
      });
      const results = await Promise.allSettled([issue('first'), issue('second')]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      const owner = results[0]!.status === 'fulfilled' ? 'first' : 'second';
      expect(await store.take(code, null)).toMatchObject({ accountId: owner, email: owner + '@example.test' });
    });

    it('R11 a competing take and reissue cannot be undone by a delayed reader', async () => {
      const code = 'DEFG5678';
      const issue = (accountId: string) => store.issue({
        accountId, email: accountId + '@example.test', codeChallenge: null, code,
      });
      await issue('original');
      const peek = store.peek.bind(store);
      const delayed = vi.spyOn(store, 'peek').mockImplementationOnce(async (...args) => {
        const snapshot = await peek(...args);
        expect(await store.take(code, null)).toMatchObject({ accountId: 'original' });
        await issue('replacement');
        return snapshot;
      });
      try {
        expect(await store.take(code, null)).toBeNull();
        expect(await store.take(code, null)).toMatchObject({ accountId: 'replacement' });
      } finally {
        delayed.mockRestore();
      }
    });
  });
}

contract('memory', async () => new MemoryPairingStore(), false);

const redisUrl = process.env.REDIS_URL;
contract('redis', async () => createPairingStore(redisUrl), !redisUrl);

describe('pairing store: no Redis configured', () => {
  it('R11 a late take cannot delete a new reservation after the original expires', async () => {
    const store = new MemoryPairingStore();
    const code = 'WXYZ6789';
    await store.issue({ accountId: 'first', email: 'one@example.test', codeChallenge: null, code, now: 0 });
    const take = store.take(code, null, 599999);
    await store.issue({ accountId: 'second', email: 'two@example.test', codeChallenge: null, code, now: 600000 });
    await take;
    expect(await store.take(code, null, 600001)).toMatchObject({ accountId: 'second' });
  });

  it('falls back to memory rather than failing', async () => {
    const store = await createPairingStore(undefined);
    expect(store).toBeInstanceOf(MemoryPairingStore);
    await store.close();
  });
});
