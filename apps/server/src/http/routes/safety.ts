import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, auditEvents } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';

/**
 * The stop switch.
 *
 * Everything an AI client does on a machine passes through one account, so one column decides
 * whether any of it happens. It is deliberately boring: no confirmation round trip, no delay, no
 * half state. A person who wants their computer left alone should not have to revoke tokens one
 * at a time and hope they found them all.
 *
 * The switch is stored, not held in memory: a restart must not quietly un-stop an account, and
 * the audit trail has to show who stopped it and when.
 */
export const safetyRoutes: FastifyPluginAsync<{
  database: Database;
  config: Config;
  auth: Auth;
}> = async (app, options) => {
  const whoami = async (request: FastifyRequest) =>
    accountForRequest(options.auth, options.database, options.config, request.headers);

  /** Whether the account is stopped right now, and why. */
  app.get('/api/pause', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const [row] = await options.database
      .select({ pausedAt: accounts.pausedAt, reason: accounts.pausedReason })
      .from(accounts)
      .where(eq(accounts.id, account.id))
      .limit(1);

    return {
      paused: Boolean(row?.pausedAt),
      reason: row?.pausedAt ? (row.reason ?? null) : null,
      since: row?.pausedAt ? row.pausedAt.toISOString() : null,
    };
  });

  /**
   * Stop, or start again.
   *
   * Both directions are one call, because resuming is the same decision as stopping and a
   * separate endpoint would invite a UI that can only ever do one of them. The audit row is
   * written in the same request as the change: a switch nobody can see the history of is a
   * switch people stop trusting.
   */
  app.post('/api/pause', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const body = (request.body ?? {}) as { paused?: unknown; reason?: unknown };
    if (typeof body.paused !== 'boolean') {
      return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'paused must be true or false.' });
    }

    const paused = body.paused;
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    const now = new Date();

    await options.database
      .update(accounts)
      .set({ pausedAt: paused ? now : null, pausedReason: paused ? reason || null : null })
      .where(eq(accounts.id, account.id));

    await options.database.insert(auditEvents).values({
      accountId: account.id,
      actor: 'user',
      action: paused ? 'account.paused' : 'account.resumed',
      subjectType: 'account',
      subjectId: account.id,
      ip: request.ip,
      // The reason is the person's own words about their own account, not a tool argument, so it
      // is the one free-text field the trail keeps.
      meta: { reason: reason || null },
    });

    return {
      paused,
      reason: paused ? reason || null : null,
      since: paused ? now.toISOString() : null,
    };
  });
};