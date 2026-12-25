import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, auditEvents, toolCalls } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import { authorized } from './step-up.js';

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


  /**
   * The whole trail, as a file.
   *
   * This is the one read that leaves with everything in it, which is why it is one of the four
   * actions that ask for a passkey: an audit log is worth stealing precisely because it says what
   * happened and when, and a session cookie is not a person.
   */
  app.get('/api/audit/export', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const { calls, events } = await authorized(options.database, account, request, { action: 'audit.export' }, async tx => {
      const calls = await tx
        .select({
          tool: toolCalls.tool,
          outcome: toolCalls.outcome,
          errorCode: toolCalls.errorCode,
          durationMs: toolCalls.durationMs,
          decision: toolCalls.decision,
          createdAt: toolCalls.createdAt,
        })
        .from(toolCalls)
        .where(eq(toolCalls.accountId, account.id))
        .orderBy(desc(toolCalls.createdAt))
        .limit(5000);

      const events = await tx
        .select({
          action: auditEvents.action,
          subjectType: auditEvents.subjectType,
          meta: auditEvents.meta,
          createdAt: auditEvents.createdAt,
        })
        .from(auditEvents)
        .where(eq(auditEvents.accountId, account.id))
        .orderBy(desc(auditEvents.createdAt))
        .limit(5000);

      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'audit.exported',
        subjectType: 'account',
        subjectId: account.id,
        ip: request.ip,
      });

      return { calls, events };
    });
    reply.header('content-disposition', 'attachment; filename="regency-audit.json"');
    return {
      exported_at: new Date().toISOString(),
      calls: calls.map((row) => ({ ...row, at: row.createdAt.toISOString(), createdAt: undefined })),
      events: events.map((row) => ({ ...row, at: row.createdAt.toISOString(), createdAt: undefined })),
    };
  });
  /**
   * What happened on this account, newest first.
   *
   * Two sources, because they answer two different questions: a tool call is "a client asked my
   * machine for something", and an audit event is "something about the account changed". Merged
   * into one list and sorted by time so the page reads as a history rather than two tables.
   *
   * Both are metadata. A tool call row holds the shape of the arguments, never their values, so
   * this endpoint cannot become a way to read back what was in a file.
   */
  app.get('/api/audit', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const asked = Number((request.query as { limit?: string }).limit ?? 50);
    const limit = Number.isFinite(asked) ? Math.min(Math.max(Math.trunc(asked), 1), 200) : 50;

    const calls = await options.database
      .select({
        tool: toolCalls.tool,
        outcome: toolCalls.outcome,
        errorCode: toolCalls.errorCode,
        durationMs: toolCalls.durationMs,
        decision: toolCalls.decision,
        createdAt: toolCalls.createdAt,
      })
      .from(toolCalls)
      .where(eq(toolCalls.accountId, account.id))
      .orderBy(desc(toolCalls.createdAt))
      .limit(limit);

    const events = await options.database
      .select({
        action: auditEvents.action,
        subjectType: auditEvents.subjectType,
        meta: auditEvents.meta,
        createdAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .where(eq(auditEvents.accountId, account.id))
      .orderBy(desc(auditEvents.createdAt))
      .limit(limit);

    // A tool call appears twice in these tables: once as the call itself and once as the audit
    // event that recorded it. The call row carries more, so the duplicate event is dropped here
    // rather than left for the reader to notice.
    const merged = [
      ...calls.map((call) => ({
        kind: 'call' as const,
        at: call.createdAt.toISOString(),
        tool: call.tool,
        outcome: call.outcome,
        errorCode: call.errorCode,
        durationMs: call.durationMs,
        decision: call.decision,
      })),
      ...events.filter((event) => !event.action.startsWith('tool.')).map((event) => ({
        kind: 'event' as const,
        at: event.createdAt.toISOString(),
        action: event.action,
        subjectType: event.subjectType,
        reason: (event.meta as { reason?: string | null } | null)?.reason ?? null,
      })),
    ]
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
      .slice(0, limit);

    return { events: merged };
  });
};
