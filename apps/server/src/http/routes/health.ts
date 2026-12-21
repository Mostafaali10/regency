import type { FastifyPluginAsync } from 'fastify';
import { SERVER_VERSION } from '../../lib/config.js';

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

  app.get('/api/health', liveness);
  app.get('/health', liveness);
  app.get('/api/health/ready', async (_request, reply) => {
    const connected = await options.checkDatabase();

    if (!connected) {
      return reply.code(503).send({ ok: false, version: SERVER_VERSION, database: 'disconnected' });
    }

    return { ok: true, version: SERVER_VERSION, database: 'connected' };
  });
};
