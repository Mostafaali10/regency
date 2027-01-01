import { sealIp } from '../../lib/ip.js';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../../db/client.js';
import { auditEvents, revocations } from '../../db/schema.js';
import { authOauthAccessToken, authOauthClient, authOauthConsent, authOauthRefreshToken } from '../../db/auth-schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import { z } from 'zod';
import { authorized, refuse } from './step-up.js';

/** The tool scopes a consent row may hold: the same two a token carries (D30). */
const CLIENT_TOOL_SCOPES = ['devices.read', 'devices.control'] as const;

/**
 * What a connection may do, in the names the token carries.
 *
 * The consent row stores these; the MCP path filters the token's claims through them on every
 * call, so narrowing this row narrows a connection that is already authorized. Identity scopes
 * such as `openid` and `profile` travel through untouched: they are not tool scopes.
 */
export function requestedClientScopes(value: unknown) {
  const checked = z.array(z.enum(['devices.read', 'devices.control'])).safeParse(value);
  if (!checked.success) refuse(400, 'E_INVALID', 'Invalid permissions.');
  const scopes = new Set<string>(checked.data);
  if (scopes.has('devices.control')) scopes.add('devices.read');
  // Read first, so the row reads the way the consent screen shows it.
  return [...scopes].sort((a, b) => CLIENT_TOOL_SCOPES.indexOf(
    a as typeof CLIENT_TOOL_SCOPES[number]) - CLIENT_TOOL_SCOPES.indexOf(b as typeof CLIENT_TOOL_SCOPES[number]));
}

function selectedDevice(query: unknown) {
  const parsed = z.object({ device_id: z.uuid() }).safeParse(query);
  if (!parsed.success) refuse(400, 'E_DEVICE_REQUIRED', 'A valid device_id is required.');
  return parsed.data.device_id;
}

export type ClientOptions = {
  database: Database;
  config: Config;
  auth: Auth;
};

/**
 * What one client may do, and how to take it away.
 *
 * The consent screen has always promised that a connection can be revoked per client; until now
 * the only switch was "sign out everywhere", which is not the same promise. A connection is one
 * consent row: this client, on this device, with these scopes. Revoking it ends the tokens that
 * consent minted and forgets the consent, so the next authorization asks again.
 */
export async function revokeClient(
  database: Database,
  authUserId: string,
  clientId: string,
  deviceId: string,
): Promise<{ tokens: number; consents: number }> {
  return database.transaction(async tx => {
    const access = await tx
      .delete(authOauthAccessToken)
      .where(and(eq(authOauthAccessToken.userId, authUserId), eq(authOauthAccessToken.clientId, clientId),
        eq(authOauthAccessToken.referenceId, deviceId)))
      .returning({ id: authOauthAccessToken.id });
    const refresh = await tx
      .delete(authOauthRefreshToken)
      .where(and(eq(authOauthRefreshToken.userId, authUserId), eq(authOauthRefreshToken.clientId, clientId),
        eq(authOauthRefreshToken.referenceId, deviceId)))
      .returning({ id: authOauthRefreshToken.id });
    const consents = await tx
      .delete(authOauthConsent)
      .where(and(eq(authOauthConsent.userId, authUserId), eq(authOauthConsent.clientId, clientId),
        eq(authOauthConsent.referenceId, deviceId)))
      .returning({ id: authOauthConsent.id });
    return { tokens: access.length + refresh.length, consents: consents.length };
  });
}

/**
 * Narrow what one connection may do, and bring its live tokens down with it.
 *
 * The consent row is what the MCP path checks on every call, so it is the row that has to change;
 * the access tokens are rewritten to match so the claim never says more than the consent does.
 */
export async function setClientScopes(
  database: Database,
  authUserId: string,
  clientId: string,
  scopes: string[],
  deviceId: string,
): Promise<{ before: string[]; after: string[] } | null> {
  return database.transaction(async tx => {
    const [existing] = await tx
      .select({ id: authOauthConsent.id, scopes: authOauthConsent.scopes })
      .from(authOauthConsent)
      .where(and(eq(authOauthConsent.userId, authUserId), eq(authOauthConsent.clientId, clientId),
        eq(authOauthConsent.referenceId, deviceId)))
      .limit(1).for('update');
    if (!existing) return null;
    const allowed: string[] = requestedClientScopes(existing.scopes.filter(s => CLIENT_TOOL_SCOPES.includes(
      s as typeof CLIENT_TOOL_SCOPES[number])));
    if (scopes.some(scope => !allowed.includes(scope))) refuse(400, 'E_INVALID', 'New access needs consent.');
    scopes = [...scopes, ...existing.scopes.filter(s => !CLIENT_TOOL_SCOPES.includes(
      s as typeof CLIENT_TOOL_SCOPES[number]))];
    await tx
      .update(authOauthConsent)
      .set({ scopes, updatedAt: new Date() })
      .where(and(eq(authOauthConsent.userId, authUserId), eq(authOauthConsent.clientId, clientId),
        eq(authOauthConsent.referenceId, deviceId)));
    const tokens = await tx.select({ id: authOauthAccessToken.id, scopes: authOauthAccessToken.scopes })
      .from(authOauthAccessToken)
      .where(and(eq(authOauthAccessToken.userId, authUserId), eq(authOauthAccessToken.clientId, clientId),
        eq(authOauthAccessToken.referenceId, deviceId))).for('update');
    for (const token of tokens) {
      await tx.update(authOauthAccessToken)
        .set({ scopes: token.scopes.filter(scope => scopes.includes(scope)) })
        .where(eq(authOauthAccessToken.id, token.id));
    }
    return { before: existing.scopes ?? [], after: scopes };
  });
}

export const clientRoutes: FastifyPluginAsync<ClientOptions> = async (app, options) => {
  const { database, config, auth } = options;

  app.get('/api/clients', async request => {
    const account = await accountForRequest(auth, database, config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    const authUserId = account.authUserId;
    if (!authUserId) return [];
    const rows = await database
      .select({
        clientId: authOauthConsent.clientId,
        scopes: authOauthConsent.scopes,
        deviceId: authOauthConsent.referenceId,
        consentedAt: authOauthConsent.createdAt,
        name: authOauthClient.name,
      })
      .from(authOauthConsent)
      .leftJoin(authOauthClient, eq(authOauthClient.clientId, authOauthConsent.clientId))
      .where(eq(authOauthConsent.userId, authUserId));
    return rows.map(row => ({
      client_id: row.clientId,
      name: row.name ?? row.clientId,
      scopes: row.scopes ?? [],
      device_id: row.deviceId,
      consented_at: row.consentedAt?.toISOString() ?? null,
    }));
  });

  app.put('/api/clients/:clientId/scopes', async request => {
    const account = await accountForRequest(auth, database, config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    const authUserId = account.authUserId;
    if (!authUserId) refuse(404, 'E_NOT_FOUND', 'No such connection.');
    const deviceId = selectedDevice(request.query);
    const { clientId } = request.params as { clientId: string };
    const scopes = requestedClientScopes((request.body as { scopes?: unknown } | undefined)?.scopes);

    return authorized(database, account, request, { action: 'client.scopes', resourceId: clientId, deviceId, scopes }, async tx => {
      const change = await setClientScopes(tx, authUserId, clientId, scopes, deviceId);
      if (!change) refuse(404, 'E_NOT_FOUND', 'No such connection.');
      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'client.scopes_changed',
        subjectType: 'client',
        subjectId: null,
        ip: sealIp(request.ip, config.keyRing),
        meta: { clientId, deviceId, before: change.before, after: change.after },
      });
      return { client_id: clientId, scopes: change.after };
    });
  });

  app.post('/api/clients/:clientId/revoke', async request => {
    const account = await accountForRequest(auth, database, config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    const authUserId = account.authUserId;
    if (!authUserId) refuse(404, 'E_NOT_FOUND', 'No such connection.');
    const deviceId = selectedDevice(request.query);
    const { clientId } = request.params as { clientId: string };

    return authorized(database, account, request, { action: 'client.revoke', resourceId: clientId, deviceId }, async tx => {
      const { tokens, consents } = await revokeClient(tx, authUserId, clientId, deviceId);
      if (tokens === 0 && consents === 0) refuse(404, 'E_NOT_FOUND', 'No such connection.');

      await tx.insert(revocations).values({
        accountId: account.id,
        subjectType: 'client',
        // A client revocation identifies one connection, including after a restore. The pair is
        // joined as plain text, not JSON: the ledger travels as a CSV row and restore.sh only
        // accepts a plain shape, so the commas and quotes of a serialised object would fail that
        // check and leave every later restore unable to prove the ledger.
        subjectId: clientId + ':' + deviceId,
        reason: 'client.revoked',
      });
      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'client.revoked',
        subjectType: 'client',
        // A client id is the client's own identifier, not one of our uuids, so it rides in meta.
        subjectId: null,
        ip: sealIp(request.ip, config.keyRing),
        meta: { clientId, deviceId, tokens, consents },
      });
      return { client_id: clientId, tokens, consents };
    });
  });
};
