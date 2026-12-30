import { existsSync, readFileSync } from 'node:fs';
import type { FastifyPluginAsync } from 'fastify';
import { SERVER_VERSION } from '../../lib/config.js';

// Read the image's build stamp once. A runtime release selection can be
// different during rollback and must never identify the serving process.
const stamp = new URL('../../build-revision', import.meta.url);
const revision = existsSync(stamp) ? readFileSync(stamp, 'utf8') : '';
const build = /^[0-9a-f]{40}$/.test(revision) ? revision : 'unknown';

/**
 * Liveness for the load balancer and the dashboard, plus database readiness.
 *
 * The database check is injected, not created here. One pool belongs to the process
 * (src/db/client.ts); a pool built inside a route opens a new connection on every probe and
 * turns a five-second health check into a connection storm. The check is also required rather
 * than defaulted: a missing one must fail the build, not fall back to libpq's environment
 * defaults and silently probe some other database.
 */
export const healthRoutes: FastifyPluginAsync<{
  checkDatabase: () => Promise<boolean>;
}> = async (app, options) => {
  const liveness = async () => ({ ok: true, version: SERVER_VERSION });

  app.get('/api/health', async (_request, reply) => {
    reply.header('X-Regency-Revision', build);
    return liveness();
  });
  app.get('/health', liveness);
  app.get('/api/health/ready', async (_request, reply) => {
    reply.header('X-Regency-Revision', build);
    const connected = await options.checkDatabase();

    if (!connected) {
      return reply.code(503).send({ ok: false, version: SERVER_VERSION, database: 'disconnected' });
    }

    return { ok: true, version: SERVER_VERSION, database: 'connected' };
  });
};
