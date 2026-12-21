import type { FastifyPluginAsync } from 'fastify';

/**
 * Devices the signed-in account owns or shares.
 *
 * TODO(regency): replace the empty list with a query scoped to the session account, and
 * make every device route pass tests/isolation (an account must never see or reach another
 * account's device). The isolation suite is the release gate: see tests/isolation/README.md.
 *
 * Answer 404 for a device the caller cannot reach, never 403: a 403 confirms the resource
 * exists and turns the endpoint into a device-existence oracle.
 *
 * TODO(regency): require a session on this route once sign-in exists. Until then the route
 * returns no data at all, which is the only safe answer without an authenticated caller.
 */
export const deviceRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/devices', async () => []);
};
