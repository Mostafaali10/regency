import type { FastifyPluginAsync } from 'fastify';
import type { Database } from '../../db/client.js';
import type { Config } from '../../lib/config.js';
import { requireSession, setSessionCookie } from './auth.js';

/**
 * Devices the signed-in account owns or shares.
 *
 * TODO(regency): replace the empty list with a query scoped to the session account, and make
 * every device route pass tests/isolation (an account must never see or reach another account's
 * device). The isolation suite is the release gate: see tests/isolation/README.md.
 *
 * Answer 404 for a device the caller cannot reach, never 403: a 403 confirms the resource
 * exists and turns the endpoint into a device-existence oracle.
 */
export const deviceRoutes: FastifyPluginAsync<{ database: Database; config: Config }> = async (
  app,
  options,
) => {
  app.get('/api/devices', async (request, reply) => {
    const session = await requireSession(options.database, request.headers.cookie, new Date());
    if (!session) {
      return reply.code(401).send({ code: 'E_UNAUTHENTICATED', message: 'Sign-in required.' });
    }
    setSessionCookie(reply, options.config, session.token);
    return [];
  });
};
