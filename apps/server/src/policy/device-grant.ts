import { and, eq, exists, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client.js';
import { authOauthConsent } from '../db/auth-schema.js';
import { accounts, deviceAccounts, devices, passkeys } from '../db/schema.js';
import { Scope } from './scopes.js';

export async function activeGrant(database: Database, deviceId: string, clientId?: string) {
  if (!z.uuid().safeParse(deviceId).success) return null;
  const rows = await database
    .select({
      deviceId: devices.id, accountId: devices.accountId, authUserId: accounts.authUserId,
      grant: deviceAccounts.scope, pausedAt: accounts.pausedAt, reason: accounts.pausedReason,
      consent: authOauthConsent.scopes,
    })
    .from(devices)
    .innerJoin(accounts, eq(devices.accountId, accounts.id))
    .innerJoin(deviceAccounts, and(
      eq(deviceAccounts.deviceId, devices.id), eq(deviceAccounts.accountId, devices.accountId),
    ))
    .leftJoin(authOauthConsent, clientId ? and(
      eq(authOauthConsent.userId, accounts.authUserId),
      eq(authOauthConsent.clientId, clientId),
      eq(authOauthConsent.referenceId, deviceId),
    ) : sql`false`)
    .where(and(
      eq(devices.id, deviceId), eq(devices.status, 'active'), isNull(devices.revokedAt),
      eq(accounts.status, 'active'), isNull(accounts.deletedAt),
      // Pre-D22 devices can already be active. Setup remains available but tools stay locked.
      exists(database.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.accountId, accounts.id))),
    )).limit(2);
  // Concurrent consents must not make the choice of permissions depend on row order.
  return rows.length === 1 ? rows[0]! : null;
}

export function scopesFromGrant(grant: readonly string[]): readonly Scope[] {
  const scopes = new Set<Scope>();
  for (const name of grant) {
    if (name === 'fs.read' || name === 'fs.write' || name === 'fs.execute') scopes.add(Scope.Read);
    if (name === 'fs.write') scopes.add(Scope.Write);
    if (name === 'fs.execute') scopes.add(Scope.Execute);
  }
  return [...scopes];
}
