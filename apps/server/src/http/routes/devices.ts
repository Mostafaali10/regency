import type { FastifyPluginAsync } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { auditEvents, deviceAccounts, devices } from '../../db/schema.js';
import type { Config } from '../../lib/config.js';
import { disconnectDevice } from '../../ws/channel.js';
import type { Auth } from '../../lib/auth.js';
import { accountForRequest } from '../../lib/session-account.js';

/**
 * What a machine allows an AI client to do.
 *
 * The device grant is the ceiling: a token cannot widen it, so a client that asks for write on a
 * machine whose owner allowed read is refused before anything is sent to that machine. Read is
 * the default, which makes write something a person turns on deliberately.
 */
export const DEVICE_GRANT_SCOPES = ['fs.read', 'fs.write', 'fs.execute'] as const;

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
