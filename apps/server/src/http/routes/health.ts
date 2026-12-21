import type { FastifyPluginAsync } from 'fastify';
import { Pool } from 'pg';
import { SERVER_VERSION } from '../../lib/config.js';

/** Liveness for the load balancer and the dashboard. Touches no database. */
export const healthRoutes: FastifyPluginAsync<{
  checkDatabase?: () => Promise<boolean>;
  databaseUrl?: string;
}> = async (app, options) => {
  const checkDatabase = options.checkDatabase ?? (async () => {
    const pool = new Pool({ connectionString: options.databaseUrl });
    try {
      await pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    } finally {
      await pool.end();
    }
  });

  const liveness = async () => ({ ok: true, version: SERVER_VERSION });

  app.get('/api/health', async () => ({ ok: true, version: SERVER_VERSION }));
  app.get('/health', liveness);
  app.get('/api/health/ready', async (_request, reply) => {
    const connected = await checkDatabase();
    if (!connected) {
      return reply.code(503).send({ ok: false, version: SERVER_VERSION, database: 'disconnected' });
    }
    return { ok: true, version: SERVER_VERSION, database: 'connected' };
  });
};
