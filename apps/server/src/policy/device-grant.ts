import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../db/client.js';
import { authOauthConsent } from '../db/auth-schema.js';
import { accounts, deviceAccounts, devices } from '../db/schema.js';
import { admittedAccount } from '../lib/accounts.js';
import { BROKER_GRANT, Scope } from './scopes.js';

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
      admittedAccount,
      // Passkeys are optional (D24). An account may connect a device on its sign-in session
      // alone; the client consent and the device grant still decide what a tool
      // call may do. The passkey stays available as a second factor for step-up actions.
    )).limit(2);
  // Concurrent consents must not make the choice of permissions depend on row order.
  return rows.length === 1 ? rows[0]! : null;
}

/**
 * The tool scopes a machine's grant allows (D30).
 *
 * The grant carries the same two names a token does, plus `fs.admin`, which is not a tool scope
 * and is deliberately ignored here: it authorises the privileged broker and nothing else, so it
 * cannot widen what a token may call.
 */
export function scopesFromGrant(grant: readonly string[]): readonly Scope[] {
  const scopes = new Set<Scope>();
  for (const name of grant) {
    if (name === Scope.Read) scopes.add(Scope.Read);
    if (name === Scope.Control) {
      scopes.add(Scope.Read);
      scopes.add(Scope.Control);
    }
  }
  return [...scopes];
}

/**
 * True when this machine carries the broker grant.
 *
 * `windows_admin` needs `devices.control` from the token and this from the machine. Because
 * `fs.admin` never appears in a token claim (`TOOL_SCOPES` in mcp/server.ts filters it out), a
 * stolen token cannot reach the broker even when it carries control.
 */
export function brokerGranted(grant: readonly string[]): boolean {
  return grant.includes(BROKER_GRANT);
}
