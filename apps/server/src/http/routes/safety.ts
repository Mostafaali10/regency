import { sealIp } from '../../lib/ip.js';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, sql, count, desc, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { accounts, auditEvents, toolCalls } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import { authorized, lockAccount, type Transaction } from './step-up.js';
import { ordered, stopAgents } from '../../ws/channel.js';

/**
 * The stop switch.
 *
 * Pause blocks new dispatch before waiting for connected agents to stop.
 * Resume requires a fresh passkey proof for the current pause.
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

  // Stopping never needs a credential. Resuming authorizes this particular pause.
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
    return ordered(account.id, async () => {
      const now = new Date();
      const change = async (tx: Transaction) => {
        await tx.update(accounts)
          .set({ pausedAt: paused ? now : null, pausedReason: paused ? reason || null : null })
          .where(eq(accounts.id, account.id));
        await tx.insert(auditEvents).values({
          accountId: account.id, actor: 'user', action: paused ? 'account.paused' : 'account.resumed',
          subjectType: 'account', subjectId: account.id, ip: sealIp(request.ip, options.config.keyRing),
          meta: { reason: paused ? reason || null : null },
        });
      };
      if (paused) {
        await options.database.transaction(async tx => {
          await lockAccount(tx, account);
          await change(tx);
        });
      } else {
        await authorized(options.database, account, request, { action: 'account.resume' }, change);
      }
      const stop = paused ? await stopAgents(account.id) : undefined;
      if (stop === 'unconfirmed') {
        return reply.code(504).send({ code: 'E_STOP_UNCONFIRMED', message: 'Account paused. An agent did not confirm it stopped.' });
      }
      return { paused, reason: paused ? reason || null : null, since: paused ? now.toISOString() : null, stop };
    });
  });

  /**
   * The whole trail, as a file.
   *
   * This is the one read that leaves with everything in it, which is why it is one of the
   * actions that ask for a passkey: an audit log is worth stealing precisely because it says what
   * happened and when, and a session cookie is not a person.
   */
  // A POST, not a GET: it changes state (it writes the export event) and it must pass the CSRF
  // hook every other write passes. A GET that a browser can be made to issue is a GET that can be
  // made to hand over an account's whole trail.
  app.post('/api/audit/export', async (request, reply) => {
    const account = await whoami(request);
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const anchor = z.object({ id: z.uuid(), at: z.iso.datetime({ offset: true }) }).nullable();
    const parsed = z.object({ cursor: z.object({ calls: anchor, events: anchor }).optional() })
      .safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'Invalid audit cursor.' });
    const cursor = parsed.data.cursor;
    const before = (table: typeof toolCalls | typeof auditEvents, key: z.infer<typeof anchor> | undefined) =>
      key === undefined ? undefined : key === null ? sql`false` :
        sql`(${table.createdAt}, ${table.id}) < (${key.at}::timestamptz, ${key.id}::uuid)`;
    const { calls, events, callTotal, eventTotal } = await authorized(options.database, account, request, { action: 'audit.export' }, async tx => {
      const calls = await tx
        .select({
          id: toolCalls.id,
          precise: sql<string>`to_char(${toolCalls.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          tool: toolCalls.tool,
          outcome: toolCalls.outcome,
          errorCode: toolCalls.errorCode,
          durationMs: toolCalls.durationMs,
          decision: toolCalls.decision,
          createdAt: toolCalls.createdAt,
        })
        .from(toolCalls)
        .where(and(eq(toolCalls.accountId, account.id), before(toolCalls, cursor?.calls)))
        .orderBy(desc(toolCalls.createdAt), desc(toolCalls.id))
        .limit(5001);

      const events = await tx
        .select({
          id: auditEvents.id,
          precise: sql<string>`to_char(${auditEvents.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          action: auditEvents.action,
          subjectType: auditEvents.subjectType,
          meta: auditEvents.meta,
          createdAt: auditEvents.createdAt,
        })
        .from(auditEvents)
        .where(and(eq(auditEvents.accountId, account.id), before(auditEvents, cursor?.events)))
        .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
        .limit(5001);

      // E03: say whether this is the whole trail. A silent cap is a file that looks complete.
      const [callTotal] = await tx
        .select({ total: count() })
        .from(toolCalls)
        .where(eq(toolCalls.accountId, account.id));
      const [eventTotal] = await tx
        .select({ total: count() })
        .from(auditEvents)
        .where(eq(auditEvents.accountId, account.id));

      await tx.insert(auditEvents).values({
        accountId: account.id,
        actor: 'user',
        action: 'audit.exported',
        subjectType: 'account',
        subjectId: account.id,
        ip: sealIp(request.ip, options.config.keyRing),
      });

      return { calls, events, callTotal: Number(callTotal?.total ?? 0), eventTotal: Number(eventTotal?.total ?? 0) };
    });
    const next = (rows: { id: string; precise: string }[]) =>
      rows.length > 5000 ? { id: rows[4999]!.id, at: rows[4999]!.precise } : null;
    const more = { calls: next(calls), events: next(events) };
    const complete = !more.calls && !more.events;
    reply.header('content-disposition', 'attachment; filename="regency-audit.json"');
    return {
      exported_at: new Date().toISOString(),
      // A file that stops at the cap without saying so is a file somebody trusts and should not.
      complete, nextCursor: complete ? null : more,
      limits: { calls: 5000, events: 5000 },
      counts: { calls: callTotal, events: eventTotal },
      calls: calls.slice(0, 5000).map((row) => ({ ...row, precise: undefined, at: row.createdAt.toISOString(), createdAt: undefined })),
      events: events.slice(0, 5000).map((row) => ({ ...row, precise: undefined, at: row.createdAt.toISOString(), createdAt: undefined })),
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
