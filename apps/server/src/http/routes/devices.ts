import { sealIp } from '../../lib/ip.js';
import type { FastifyPluginAsync } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { auditEvents, deviceAccounts, devices, revocations } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import { ordered, stopAgents } from '../../ws/channel.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest, headersFrom } from '../../lib/session-account.js';
import { personalInvite } from '../../lib/invites.js';
import type { AgentChannel } from '../../ws/channel.js';
import { accountPaused, beginToolCall, finishToolCall } from '../../mcp/server.js';
import { authorized, refuse, requestedScopes } from './step-up.js';
import { activeGrant, scopesFromGrant } from '../../policy/device-grant.js';
import { Scope } from '../../policy/scopes.js';
import { randomUUID } from 'node:crypto';

/**
 * What a refusal from the device means, as an HTTP status.
 *
 * These are answers, not server faults: a machine that is asleep, busy, slow or outside the grant
 * has said something the person can act on. Answering 500 for all of them told the dashboard
 * "something went wrong on our side" about a laptop that was simply closed.
 */
function statusForDeviceError(code: string): number {
  switch (code) {
    case 'E_DEVICE_OFFLINE':
      return 503;
    case 'E_DEVICE_BUSY':
      return 429;
    case 'E_TIMEOUT':
      return 504;
    case 'E_SCOPE_DENIED':
      return 403;
    default:
      return 502;
  }
}

/**
 * Devices the signed-in account owns.
 *
 * Every query here is scoped by the session's account id, and a device the caller cannot reach
 * answers 404 rather than 403: a 403 confirms the resource exists and turns the endpoint into a
 * device-existence oracle. tests/isolation is the gate that proves the scoping, not this comment.
 */
export const deviceRoutes: FastifyPluginAsync<{
  database: Database;
  config: Config;
  auth: Auth;
  /** The agent channel, once the WebSocket is attached; null before that. */
  getChannel?: () => AgentChannel | null;
}> = async (app, options) => {
  // Better Auth needs a token to revoke a session. Keep that lookup on the server.
  app.get('/api/sessions', async (request, reply) => {
    const account = await accountForRequest(options.auth, options.database, options.config, request.headers);
    if (!account) return reply.code(401).send();
    const sessions = await options.auth.api.listSessions({ headers: headersFrom(request.headers) });
    return reply.header('Cache-Control', 'no-store').send(sessions.map(row => ({
      id: row.id, current: row.id === account.sessionId, createdAt: row.createdAt,
    })));
  });

  app.post('/api/sessions/:id/end', async (request, reply) => {
    const account = await accountForRequest(options.auth, options.database, options.config, request.headers);
    if (!account) return reply.code(401).send();
    const { id } = request.params as { id: string };
    if (id === account.sessionId) return reply.code(409).send();
    const headers = headersFrom(request.headers);
    const sessions = await options.auth.api.listSessions({ headers });
    const target = sessions.find(row => row.id === id);
    if (!target) return reply.code(404).send();
    const result = await options.auth.api.revokeSession({ headers, body: { token: target.token } });
    return reply.code(result.status ? 204 : 503).send();
  });

  /**
   * Who the dashboard is signed in as.
   *
   * The session is better-auth's; the name and status come from the account row it maps to, so
   * the dashboard never has to know the library's payload shape. This is what the web app reads
   * in place of the handwritten /api/auth/me, which stays until its own tests move over.
   */
  app.get('/api/me', async (request, reply) => {
    const account = await accountForRequest(
      options.auth,
      options.database,
      options.config,
      request.headers,
    );

    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    return {
      id: account.id,
      name: account.name,
      status: account.status,
      /**
       * The picture better-auth kept from Google, for the avatar in the dashboard header. Null
       * when the provider sent none, which is the only case the header falls back to initials.
       */
      image: account.image,
      /**
       * The personal invite: the code, how many people it has admitted, and the cap. The header
       * menu and the invite panel read the same numbers, and both come from here rather than from
       * a second endpoint that could disagree.
       */
      invite: await personalInvite(options.database, account.id),
    };
  });

  /**
   * Read one text file on a machine the signed-in account owns.
   *
   * This is the dashboard's own way in, without an AI client and without OAuth: the person is
   * already signed in, the device is theirs, and reading is the grant every machine starts with.
   * It goes down the same channel and the same tool as an MCP call, so what the dashboard shows is
   * what a client would get, and the device's path roots and link checks still decide.
   */
  app.post('/api/devices/:id/read', async (request, reply) => {
    const account = await accountForRequest(
      options.auth,
      options.database,
      options.config,
      request.headers,
    );
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    // A stop covers this path too. The dashboard is the owner's own way in, but a paused account
    // is paused for everything that reaches a machine, or it is not a stop.
    const paused = await accountPaused(options.database, account.id);
    if (paused !== null) {
      return reply.code(423).send({ code: 'E_PAUSED', message: paused });
    }

    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { path?: unknown };
    const path = typeof body.path === 'string' ? body.path.trim() : '';

    if (!path) {
      return reply.code(400).send({ code: 'E_BAD_ARGS', message: 'A file path is required.' });
    }

    // A device this account does not own is a 404, never a 403: a 403 would confirm it exists.
    const device = await activeGrant(options.database, id);
    if (!device || device.accountId !== account.id) {
      return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'No such device.' });
    }
    const granted = scopesFromGrant(device.grant);
    if (!granted.includes(Scope.Read)) {
      return reply
        .code(403)
        .send({ code: 'E_SCOPE_DENIED', message: 'This machine does not allow reads.' });
    }

    const channel = options.getChannel?.() ?? null;
    if (!channel) {
      return reply
        .code(503)
        .send({ code: 'E_CHANNEL_DOWN', message: 'The agent channel is not running.' });
    }

    const startedAt = Date.now();
    const tool = 'fs_read';
    const args = { path, encoding: 'utf8' };

    // A dashboard read is a tool call like any other, so it opens the same trail row before it
    // leaves and closes it with its outcome. Without this the one door that does not go through
    // the MCP endpoint was the one door with no record in tool_calls or audit_events.
    const toolCallId = await beginToolCall({
      database: options.database,
      log: request.log,
      accountId: account.id,
      deviceId: device.deviceId,
      tool,
      ip: sealIp(request.ip, options.config.keyRing),
      args,
      idempotencyKey: null,
    });

    const trail = {
      database: options.database,
      log: request.log,
      accountId: account.id,
      deviceId: device.deviceId,
      tool,
      ip: sealIp(request.ip, options.config.keyRing),
    };

    let answer: Awaited<ReturnType<AgentChannel['request']>>;

    try {
      answer = await channel.request(device.deviceId, {
        tool,
        args,
        actionId: randomUUID(),
        scopes: granted,
        toolCallId: toolCallId ?? undefined,
        accountId: account.id,
      });
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'E_INTERNAL';
      await finishToolCall({
        ...trail,
        toolCallId,
        outcome: 'failed',
        errorCode: code,
        durationMs: Date.now() - startedAt,
      });
      return reply.code(statusForDeviceError(code)).send({
        code,
        message: (error as Error).message,
      });
    }

    const elapsed = Date.now() - startedAt;

    await finishToolCall({
      ...trail,
      toolCallId,
      outcome: answer.ok ? 'ok' : 'failed',
      errorCode: answer.ok ? null : (answer.error?.code ?? null),
      durationMs: elapsed,
    });

    if (!answer.ok) {
      return reply.code(502).send({
        code: answer.error?.code ?? 'E_INTERNAL',
        message: answer.error?.message ?? 'The machine refused the read.',
        elapsed_ms: elapsed,
      });
    }

    const result = (answer.result ?? {}) as { text?: string; bytes?: number; sha256?: string; path?: string };

    return {
      path: result.path ?? path,
      text: result.text ?? '',
      bytes: result.bytes ?? 0,
      sha256: result.sha256 ?? '',
      elapsed_ms: elapsed,
    };
  });

  app.get('/api/devices', async (request, reply) => {
    // The dashboard's session is better-auth's (D18). The account row it maps to is the one
    // devices hang from, created on first use.
    const account = await accountForRequest(
      options.auth,
      options.database,
      options.config,
      request.headers,
    );
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    const rows = await options.database
      .select({
        id: devices.id,
        name: devices.name,
        status: devices.status,
        lastSeen: devices.lastSeen,
        agentVersion: devices.agentVersion,
        scopes: deviceAccounts.scope,
      })
      .from(devices)
      .leftJoin(
        deviceAccounts,
        and(eq(deviceAccounts.deviceId, devices.id), eq(deviceAccounts.accountId, account.id)),
      )
      .where(and(eq(devices.accountId, account.id), isNull(devices.revokedAt)))
      .orderBy(desc(devices.lastSeen));

    const channel = options.getChannel?.() ?? null;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      // Live presence, not a guess from last_seen: only an open socket proves the machine is up.
      connected: row.status === 'active' && (channel?.isConnected(row.id) ?? false),
      last_seen: row.lastSeen?.toISOString() ?? null,
      agent_version: row.agentVersion,
      scopes: row.scopes ?? [],
    }));
  });

  for (const operation of ['approve', 'revoke'] as const) {
    app.post('/api/devices/:id/' + operation, async (request, reply) => {
      const account = await accountForRequest(options.auth, options.database, options.config, request.headers);
      if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
      const { id } = request.params as { id: string };
      const approve = operation === 'approve';
      const action = approve ? 'device.add' : 'device.revoke';
      return ordered(account.id, async () => {
        const result = await authorized(options.database, account, request, { action, resourceId: id }, async tx => {
          const [device] = await tx.update(devices)
            .set(approve ? { status: 'active' } : { status: 'revoked', revokedAt: new Date() })
            .where(and(eq(devices.id, id), eq(devices.accountId, account.id), isNull(devices.revokedAt)))
            .returning({ id: devices.id, status: devices.status });
          if (!device) refuse(404, 'E_NOT_FOUND', 'No such device.');
          if (!approve) {
            // Written with the revocation, not after it: a ledger row that can be lost is a
            // revocation a restore can undo.
            await tx.insert(revocations).values({
              accountId: account.id,
              subjectType: 'device',
              subjectId: id,
              reason: 'device.revoked',
            });
          }
          await tx.insert(auditEvents).values({
            accountId: account.id, actor: 'user', action: approve ? 'device.approved' : 'device.revoked',
            subjectType: 'device', subjectId: id, ip: sealIp(request.ip, options.config.keyRing),
          });
          return device;
        });
        if (approve) return result;
        const stop = await stopAgents(account.id, result.id);
        if (stop === 'unconfirmed') {
          return reply.code(504).send({ code: 'E_STOP_UNCONFIRMED', message: 'Device revoked. The agent did not confirm it stopped.' });
        }
        return { ...result, stop };
      });
    });
  }

  app.put('/api/devices/:id/scopes', async request => {
    const account = await accountForRequest(options.auth, options.database, options.config, request.headers);
    if (!account) refuse(401, 'E_UNAUTHENTICATED', 'Sign-in required.');
    const { id } = request.params as { id: string };
    const scopes = requestedScopes((request.body as { scopes?: unknown } | undefined)?.scopes);
    return authorized(options.database, account, request, { action: 'device.scopes', resourceId: id, scopes }, async tx => {
      const match = and(eq(deviceAccounts.deviceId, id), eq(deviceAccounts.accountId, account.id));
      const [before] = await tx.select({ scope: deviceAccounts.scope }).from(deviceAccounts).where(match);
      const updated = await tx.update(deviceAccounts).set({ scope: scopes }).where(match)
        .returning({ id: deviceAccounts.deviceId });
      if (updated.length !== 1) refuse(404, 'E_NOT_FOUND', 'No such device.');
      await tx.insert(auditEvents).values({
        accountId: account.id, actor: 'user', action: 'device.scopes_changed',
        subjectType: 'device', subjectId: id, ip: sealIp(request.ip, options.config.keyRing), meta: { before: before!.scope, after: scopes },
      });
      return { id, scopes };
    });
  });
};
