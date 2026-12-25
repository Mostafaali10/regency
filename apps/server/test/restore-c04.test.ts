import { afterAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { accounts, deviceAccounts, devices, invitedEmails, revocations } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';
import { randomBytes, randomUUID } from 'node:crypto';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'c04-session-secret-00000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('C04: a revocation survives the restore that undoes it', () => {
  it('re-applies the ledger to a device that came back with the snapshot', async () => {
    const email = 'c04-' + Date.now() + '@example.test';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) }).onConflictDoNothing();
    const [account] = await database.db
      .insert(accounts)
      .values({
        googleSub: 'google-c04-' + randomUUID(),
        email: 'not-read-here',
        emailHash: hashEmail(email),
        name: 'Restore Drill',
        status: 'active',
      })
      .returning({ id: accounts.id });
    expect(account?.id).toBeTruthy();

    const deviceId = randomUUID();
    await database.db.insert(devices).values({
      id: deviceId,
      accountId: account!.id,
      name: 'Laptop',
      keyAlg: 'ed25519',
      publicKey: randomBytes(32),
      status: 'active',
    });
    await database.db.insert(deviceAccounts).values({
      deviceId,
      accountId: account!.id,
      role: 'owner',
      scope: ['fs.write'],
    });

    // Revoked after the snapshot was taken: the only record that it must stay gone is the ledger,
    // which the dump does not carry.
    await database.db.insert(revocations).values({
      accountId: account!.id,
      subjectType: 'device',
      subjectId: deviceId,
      reason: 'device.revoked',
    });

    // The restore put the device and its grant back exactly as the snapshot had them.
    const [before] = await database.db
      .select({ status: devices.status, revokedAt: devices.revokedAt })
      .from(devices)
      .where(eq(devices.id, deviceId));
    expect(before?.status).toBe('active');
    expect(before?.revokedAt).toBeNull();

    const { reconcileAfterRestore } = await import('../scripts/reconcile-restore.mjs');
    const outcome = await reconcileAfterRestore(config.DATABASE_URL);
    expect(outcome.devices).toBeGreaterThanOrEqual(1);

    const [after] = await database.db
      .select({ status: devices.status, revokedAt: devices.revokedAt })
      .from(devices)
      .where(eq(devices.id, deviceId));
    expect(after?.status).toBe('revoked');
    expect(after?.revokedAt).not.toBeNull();

    // And the grant is gone, so nothing can dispatch to it even if the row were reactivated.
    const grants = await database.db
      .select({ deviceId: deviceAccounts.deviceId })
      .from(deviceAccounts)
      .where(and(eq(deviceAccounts.deviceId, deviceId), eq(deviceAccounts.accountId, account!.id)));
    expect(grants).toHaveLength(0);
  });
});
