import type { FastifyPluginAsync } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { auditEvents, deviceAccounts, devices } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import { disconnectDevice } from '../../ws/channel.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';
import type { AgentChannel } from '../../ws/channel.js';
import { accountPaused, beginToolCall, finishToolCall, scopesFromGrant } from '../../mcp/server.js';
import { STEP_UP_REQUIRED, takeStepUp } from './passkeys.js';
import { Scope } from '../../policy/scopes.js';
import { randomUUID } from 'node:crypto';

/**
 * What a machine allows an AI client to do.
 *
 * The device grant is the ceiling: a token cannot widen it, so a client that asks for write on a
 * machine whose owner allowed read is refused before anything is sent to that machine. Read is
 * the default, which makes write something a person turns on deliberately.
 */
export const DEVICE_GRANT_SCOPES = ['fs.read', 'fs.write', 'fs.execute'] as const;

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

    return { id: account.id, name: account.name, status: account.status };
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
    const [device] = await options.database
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.id, id), eq(devices.accountId, account.id)))
      .limit(1);

    if (!device) {
      return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'No such device.' });
    }

    // The machine's own grant is the ceiling here too, exactly as it is for a token.
    const [grant] = await options.database
      .select({ scope: deviceAccounts.scope })
      .from(deviceAccounts)
      .where(and(eq(deviceAccounts.deviceId, device.id), eq(deviceAccounts.accountId, account.id)))
      .limit(1);

    // The same mapping the MCP path uses, so a grant means the same thing on both doors.
    const granted = scopesFromGrant(grant?.scope ?? ['fs.read']);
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
      deviceId: device.id,
      tool,
      ip: request.ip,
      args,
      idempotencyKey: null,
    });

    const trail = {
      database: options.database,
      log: request.log,
      accountId: account.id,
      deviceId: device.id,
      tool,
      ip: request.ip,
    };

    let answer: Awaited<ReturnType<AgentChannel['request']>>;

    try {
      answer = await channel.request(device.id, {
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

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      last_seen: row.lastSeen?.toISOString() ?? null,
      agent_version: row.agentVersion,
      scopes: row.scopes ?? ['fs.read'],
    }));
  });

  /**
   * Approve a device that paired while the account already had one.
   *
   * Until this runs the device is inert: the channel refuses a socket for anything that is not
   * active, so an unapproved machine can do nothing at all.
   */
  app.post('/api/devices/:id/approve', async (request, reply) => {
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

    // One of the four actions a session alone may not perform (plan 2.3). A passkey answers for
    // it once one is enrolled; before that there is nothing to answer with, and the gate opens.
    if (!(await takeStepUp(options.database, account.id, 'device.add'))) {
      return reply.code(428).send(STEP_UP_REQUIRED);
    }
    const { id } = request.params as { id: string };
    const updated = await options.database
      .update(devices)
      .set({ status: 'active' })
      .where(
        and(
          eq(devices.id, id),
          eq(devices.accountId, account.id),
          isNull(devices.revokedAt),
        ),
      )
      .returning({ id: devices.id, status: devices.status });

    const device = updated[0];
    if (!device) {
      return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'No such device.' });
    }
    return { id: device.id, status: device.status };
  });

  /**
   * What this machine allows.
   *
   * Narrowing takes effect on the next call, because the MCP endpoint reads the grant every time;
   * a token already issued keeps its own scopes but cannot use more than this row allows.
   */
  app.put('/api/devices/:id/scopes', async (request, reply) => {
    const account = await accountForRequest(
      options.auth,
      options.database,
      options.config,
      request.headers,
    );
    if (!account) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }

    // One of the four actions a session alone may not perform (plan 2.3). A passkey answers for
    // it once one is enrolled; before that there is nothing to answer with, and the gate opens.
    if (!(await takeStepUp(options.database, account.id, 'device.scopes'))) {
      return reply.code(428).send(STEP_UP_REQUIRED);
    }
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { scopes?: unknown };
    if (!Array.isArray(body.scopes) || body.scopes.some((entry) => typeof entry !== 'string')) {
      return reply
        .code(400)
        .send({ code: 'E_INVALID', message: 'scopes must be an array of strings.' });
    }

    const requested = body.scopes as string[];
    const unknown = requested.filter(
      (entry) => !DEVICE_GRANT_SCOPES.includes(entry as (typeof DEVICE_GRANT_SCOPES)[number]),
    );
    if (unknown.length > 0) {
      return reply
        .code(400)
        .send({ code: 'E_INVALID', message: `Unknown scope: ${unknown.join(', ')}` });
    }

    // Write and execute both imply read: a machine that may change a file may read it, and a
    // grant that said otherwise would fail every call in a way nobody could explain.
    const granted = new Set(requested);
    if (granted.has('fs.write') || granted.has('fs.execute')) {
      granted.add('fs.read');
    }
    const scopes = [...granted].sort();

    const device = (
      await options.database
        .select({ id: devices.id })
        .from(devices)
        .where(
          and(eq(devices.id, id), eq(devices.accountId, account.id), isNull(devices.revokedAt)),
        )
        .limit(1)
    )[0];
    if (!device) {
      return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'No such device.' });
    }

    const before =
      (
        await options.database
          .select({ scope: deviceAccounts.scope })
          .from(deviceAccounts)
          .where(and(eq(deviceAccounts.deviceId, id), eq(deviceAccounts.accountId, account.id)))
          .limit(1)
      )[0]?.scope ?? [];

    await options.database
      .update(deviceAccounts)
      .set({ scope: scopes })
      .where(and(eq(deviceAccounts.deviceId, id), eq(deviceAccounts.accountId, account.id)));

    await options.database.insert(auditEvents).values({
      accountId: account.id,
      actor: 'user',
      action: 'device.scopes_changed',
      subjectType: 'device',
      subjectId: id,
      ip: request.ip,
      meta: { before, after: scopes },
    });

    return { id, scopes };
  });

  app.post('/api/devices/:id/revoke', async (request, reply) => {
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

    // One of the four actions a session alone may not perform (plan 2.3). A passkey answers for
    // it once one is enrolled; before that there is nothing to answer with, and the gate opens.
    if (!(await takeStepUp(options.database, account.id, 'device.revoke'))) {
      return reply.code(428).send(STEP_UP_REQUIRED);
    }
    const { id } = request.params as { id: string };
    const updated = await options.database
      .update(devices)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(and(eq(devices.id, id), eq(devices.accountId, account.id)))
      .returning({ id: devices.id, status: devices.status });

    const device = updated[0];
    if (!device) {
      return reply.code(404).send({ code: 'E_NOT_FOUND', message: 'No such device.' });
    }

    // A revoked device must lose its live socket now, not at the next reconnect.
    disconnectDevice(device.id);
    return { id: device.id, status: device.status };
  });
};
