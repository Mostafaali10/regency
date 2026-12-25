import { timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { renderMetrics } from '../../lib/metrics.js';

/** The addresses that mean "this machine", including the IPv4 form Node reports on a dual stack. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * GET /metrics, in the Prometheus text format.
 *
 * Two ways to be allowed: present the token the deployment set, or ask from the machine itself.
 * Without a token configured the numbers stay on the box, because the route names, the status
 * codes and how busy each one is describe the product's shape to whoever can read them.
 */
export const metricsRoutes: FastifyPluginAsync<{ token?: string }> = async (app, options) => {
  app.get('/metrics', async (request, reply) => {
    if (options.token) {
      const header = request.headers.authorization ?? '';
      const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
      if (!sameSecret(given, options.token)) {
        return reply.code(401).send({
          code: 'E_METRICS_TOKEN',
          message: 'A metrics token is required.',
        });
      }
    } else if (!LOOPBACK.has(request.ip)) {
      return reply.code(403).send({
        code: 'E_METRICS_LOCAL_ONLY',
        message: 'Metrics are readable from this machine until METRICS_TOKEN is set.',
      });
    }

    reply.type('text/plain; version=0.0.4; charset=utf-8');
    return renderMetrics();
  });
};
