import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db/client.js';
import { accounts, passkeys, stepUps } from '../src/db/schema.js';
import { takeStepUp } from '../src/http/routes/passkeys.js';
import { hashEmail } from '../src/lib/accounts.js';

/**
 * The rule behind the four account actions, tested where it lives.
 *
 * The WebAuthn ceremony itself needs a real authenticator and a real browser, so what is proven
 * here is the decision that ceremony feeds: whether this account, right now, has an unused
 * confirmation for this action. That decision is the part a bug would silently open.
 */
const database = createDb(process.env.DATABASE_URL);

afterAll(async () => {
  await database.close();
});

async function makeAccount(): Promise<string> {
  const email =
    'step-up-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '@example.test';
  const [row] = await database.db
    .insert(accounts)
    .values({ email: 'x', emailHash: hashEmail(email), name: 'Step Up' })
    .returning({ id: accounts.id });
  return row!.id;
}

async function enrol(accountId: string): Promise<void> {
  await database.db.insert(passkeys).values({
    accountId,
    credentialId: 'cred-' + Math.random().toString(16).slice(2),
    publicKey: 'pk',
    counter: 0,
  });
}

async function confirm(accountId: string, action: string, when: Date): Promise<void> {
  await database.db.insert(stepUps).values({
    accountId,
    action,
    challenge: 'chal-' + Math.random().toString(16).slice(2),
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: when,
  });
}

describe('the passkey step-up gate', () => {
  it('opens while the account has no passkey, because there is nothing to confirm with', async () => {
    const accountId = await makeAccount();
    expect(await takeStepUp(database.db, accountId, 'device.revoke')).toBe(true);
  });

  it('closes once a passkey exists and nothing has been confirmed', async () => {
    const accountId = await makeAccount();
    await enrol(accountId);
    expect(await takeStepUp(database.db, accountId, 'device.revoke')).toBe(false);
  });

  it('opens for a fresh confirmation, and only once', async () => {
    const accountId = await makeAccount();
    await enrol(accountId);
    await confirm(accountId, 'device.revoke', new Date());

    expect(await takeStepUp(database.db, accountId, 'device.revoke')).toBe(true);
    // The second call is the point: one fingerprint must not authorise two revocations.
    expect(await takeStepUp(database.db, accountId, 'device.revoke')).toBe(false);
  });

  it('does not let a confirmation for one action pay for another', async () => {
    const accountId = await makeAccount();
    await enrol(accountId);
    await confirm(accountId, 'device.scopes', new Date());

    expect(await takeStepUp(database.db, accountId, 'device.revoke')).toBe(false);
    expect(await takeStepUp(database.db, accountId, 'device.scopes')).toBe(true);
  });

  it('refuses a confirmation that is older than the window', async () => {
    const accountId = await makeAccount();
    await enrol(accountId);
    await confirm(accountId, 'audit.export', new Date(Date.now() - 10 * 60 * 1000));

    expect(await takeStepUp(database.db, accountId, 'audit.export')).toBe(false);
  });
});