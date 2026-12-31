import { z } from 'zod';
import { activeOperatorInvites, finishOperatorInvite, issueOperatorInvite } from '../../lib/operator-invitations.js';
import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { Database } from '../../db/client.js';
import { accounts, devices, invitedEmails, sessions, toolCalls, auditEvents } from '../../db/schema.js';
import { decryptField } from '../../lib/field-crypto.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import { admitWaitlisted, listWaitlist } from '../../lib/admission.js';
import { refuse } from './step-up.js';

export type OperatorOptions = {
  getChannel: () => { isConnected(id: string): boolean } | null;
  database: Database;
  config: Config;
  auth: Auth;
};

/**
 * The operator's view of the beta: who is on it, what they have paired, who is waiting.
 *
 * There is no admin product here on purpose. This is one page for the person running the beta,
 * gated by an explicit list of addresses in OPERATOR_EMAILS; with that unset the routes do not
 * exist, so a deployment cannot accidentally publish a list of its users or hand out places in
 * the line. Anyone not on the list gets 404 rather than 403: whether an operator surface exists is
 * not something a stranger needs to learn.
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

  /**
   * The caller, if they are an operator.
   *
   * One function rather than the same four checks in every handler: a second route that repeats
   * the gate is a second route that can be written slightly differently.
   */
  async function operator(request: FastifyRequest): Promise<{ accountId: string }> {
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
    return { accountId: account.id };
  }

  app.get('/api/operator/invitations', async (request, reply) => {
    await operator(request);
    return reply.header('Cache-Control', 'no-store').send(await activeOperatorInvites(database));
  });

  app.post('/api/operator/invitations', async (request, reply) => {
    const caller = await operator(request);
    return reply.header('Cache-Control', 'no-store').code(201)
      .send(await issueOperatorInvite(database, caller.accountId));
  });

  app.post('/api/operator/invitations/:id/revoke', async (request, reply) => {
    const caller = await operator(request);
    const id = z.uuid().safeParse((request.params as { id: string }).id);
    if (!id.success) refuse(400, 'E_BAD_ARGS', 'Invalid invitation.');
    const changed = await database.transaction(tx =>
      finishOperatorInvite(tx, caller.accountId, { revoke: id.data }));
    return reply.code(changed ? 204 : 409).send();
  });

  app.get('/api/operator/overview', async request => {
    await operator(request);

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

    const channel = options.getChannel();
    const active = await database.select({ id: devices.id }).from(devices).where(eq(devices.status, 'active'));
    const [recent] = await database.execute(sql`
      select
        (select count(*)::int from ${toolCalls}
          where outcome = 'failed' and created_at between now() - interval '24 hours' and now()) as failures,
        (select count(*)::int from ${auditEvents}
          where action = 'invitation.issued' and created_at between now() - interval '24 hours' and now()) as issued
    `).then(result => result.rows);

    const devicesByAccount = new Map(deviceCounts.map(row => [row.accountId, Number(row.count)]));
    const sessionsByAccount = new Map(lastSessions.map(row => [row.accountId, row.last]));

    return {
      accountCount: rows.length,
      connectedDevices: active.filter(device => channel?.isConnected(device.id)).length,
      failedCalls24h: recent!.failures,
      invitationsIssued24h: recent!.issued,
      operators: operatorEmails(config).length,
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

  /**
   * The line, in order, with the ones already admitted kept below it.
   *
   * The same rule as the overview: the page asks, the server decides, and a non-operator learns
   * nothing except that the route is not there.
   */
  app.get('/api/operator/waitlist', async request => {
    await operator(request);
    const query = request.query as { limit?: string; offset?: string };
    const limit = Number(query.limit ?? 25);
    const offset = Number(query.offset ?? 0);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      refuse(400, 'E_BAD_ARGS', 'Invalid waitlist page.');
    }
    return listWaitlist(database, config, limit, offset);
  });

  /**
   * Admit one person by hand.
   *
   * This is the second door into the product, next to an invite: it closes the waitlist row, puts
   * the address on the allowlist (the admin override, so the admission survives a fresh sign-in)
   * and admits the account if the person has signed in and has one.
   */
  app.post('/api/operator/waitlist/:id/admit', async request => {
    const caller = await operator(request);
    const { id } = request.params as { id: string };
    const result = await admitWaitlisted(database, config, { id, operatorAccountId: caller.accountId });
    if (!result.ok) {
      refuse(404, 'E_NOT_FOUND', 'No such entry.');
    }
    return { admitted: true, account: result.accountId };
  });
};
