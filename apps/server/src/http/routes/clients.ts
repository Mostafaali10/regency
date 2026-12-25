import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../../db/client.js';
import { auditEvents, revocations } from '../../db/schema.js';
import { authOauthAccessToken, authOauthClient, authOauthConsent, authOauthRefreshToken } from '../../db/auth-schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import { authorized, refuse } from './step-up.js';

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
): Promise<{ tokens: number; consents: number }> {
  return database.transaction(async tx => {
    const access = await tx
      .delete(authOauthAccessToken)
      .where(and(eq(authOauthAccessToken.userId, authUserId), eq(authOauthAccessToken.clientId, clientId)))
      .returning({ id: authOauthAccessToken.id });
    const refresh = await tx
      .delete(authOauthRefreshToken)
      .where(and(eq(authOauthRefreshToken.userId, authUserId), eq(authOauthRefreshToken.clientId, clientId)))
      .returning({ id: authOauthRefreshToken.id });
    const consents = await tx
      .delete(authOauthConsent)
      .where(and(eq(authOauthConsent.userId, authUserId), eq(authOauthConsent.clientId, clientId)))
      .returning({ id: authOauthConsent.id });
    return { tokens: access.length + refresh.length, consents: consents.length };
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

  app.post('/api/clients/:clientId/revoke', async request => {
    const account = await accountForRequest(auth, database, config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    const authUserId = account.authUserId;
    if (!authUserId) refuse(404, 'E_NOT_FOUND', 'No such connection.');
    const { clientId } = request.params as { clientId: string };

    return authorized(database, account, request, { action: 'client.revoke', resourceId: clientId }, async tx => {
      const { tokens, consents } = await revokeClient(database, authUserId, clientId);
      if (tokens === 0 && consents === 0) refuse(404, 'E_NOT_FOUND', 'No such connection.');

      await tx.insert(revocations).values({
        accountId: account.id,
        subjectType: 'client',
        subjectId: clientId,
        reason: 'client.revoked',
      });
      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'client.revoked',
        subjectType: 'client',
        // A client id is the client's own identifier, not one of our uuids, so it rides in meta.
        subjectId: null,
        ip: request.ip,
        meta: { clientId, tokens, consents },
      });
      return { client_id: clientId, tokens, consents };
    });
  });
};
