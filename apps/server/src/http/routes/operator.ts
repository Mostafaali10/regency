import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../../db/client.js';
import { accounts, devices, invitedEmails, sessions } from '../../db/schema.js';
import { decryptField } from '../../lib/field-crypto.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import { refuse } from './step-up.js';

export type OperatorOptions = {
  database: Database;
  config: Config;
  auth: Auth;
};

/**
 * The operator's view of the beta: who is on it, what they have paired, and what is waiting.
 *
 * There is no admin product here on purpose. This is one page for the person running the beta,
 * gated by an explicit list of addresses in OPERATOR_EMAILS; with that unset the route does not
 * exist, so a deployment cannot accidentally publish a list of its users. Anyone not on the list
 * gets 404 rather than 403: whether an operator surface exists is not something a stranger needs
 * to learn.
 */
export function operatorEmails(config: Config): string[] {
  return (config.OPERATOR_EMAILS ?? '')
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(entry => entry.length > 0);
}

/**
 * Read a sealed address, or say that it cannot be read.
 *
 * One row sealed with a key that has left the ring must not take the whole overview down; it is
 * shown as unreadable instead.
 */
function openOrNull(value: string, ring: Config['keyRing']): string | null {
  try {
    return decryptField(value, ring);
  } catch {
    return null;
  }
}

export const operatorRoutes: FastifyPluginAsync<OperatorOptions> = async (app, options) => {
  const { database, config, auth } = options;

  app.get('/api/operator/overview', async request => {
    const allowed = operatorEmails(config);
    if (allowed.length === 0) {
      refuse(404, 'E_NOT_FOUND', 'Not found.');
    }
    const account = await accountForRequest(auth, database, config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    // The session carries the account id, not the address: the sealed address is read here, once.
    const [caller] = await database
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, account.id))
      .limit(1);
    if (!caller) refuse(404, 'E_NOT_FOUND', 'Not found.');
    const callerEmail = openOrNull(caller.email, config.keyRing)?.toLowerCase() ?? '';
    if (!allowed.includes(callerEmail)) {
      refuse(404, 'E_NOT_FOUND', 'Not found.');
    }

    const rows = await database
      .select({
        id: accounts.id,
        name: accounts.name,
        status: accounts.status,
        email: accounts.email,
        createdAt: accounts.createdAt,
        pausedAt: accounts.pausedAt,
      })
      .from(accounts)
      .orderBy(desc(accounts.createdAt));

    // Counts per account in two grouped reads rather than a correlated subquery per row: the
    // list is small today, and this stays readable when it is not.
    const deviceCounts = await database
      .select({ accountId: devices.accountId, count: sql<number>`count(*)` })
      .from(devices)
      .groupBy(devices.accountId);
    const lastSessions = await database
      .select({ accountId: sessions.accountId, last: sql<string | null>`max(${sessions.lastUsedAt})` })
      .from(sessions)
      .groupBy(sessions.accountId);
    const [inviteCount] = await database
      .select({ count: sql<number>`count(*)` })
      .from(invitedEmails);

    const devicesByAccount = new Map(deviceCounts.map(row => [row.accountId, Number(row.count)]));
    const sessionsByAccount = new Map(lastSessions.map(row => [row.accountId, row.last]));

    return {
      operators: allowed.length,
      invites: Number(inviteCount?.count ?? 0),
      accounts: rows.map(row => ({
        id: row.id,
        name: row.name,
        status: row.status,
        // The address is sealed at rest; this view is one of the two places it is opened, and
        // only for someone on the list above.
        email: openOrNull(row.email, config.keyRing),
        created_at: row.createdAt?.toISOString() ?? null,
        paused: row.pausedAt !== null,
        devices: devicesByAccount.get(row.id) ?? 0,
        last_session: sessionsByAccount.get(row.id) ?? null,
      })),
    };
  });
};
