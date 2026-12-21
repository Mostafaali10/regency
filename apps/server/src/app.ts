import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { Database } from './db/client.js';
import type { Config } from './lib/config.js';
import { healthRoutes } from './http/routes/health.js';
import { deviceRoutes } from './http/routes/devices.js';
import { registerMcpRoute } from './mcp/server.js';
import { authRoutes, type GoogleOAuth } from './http/routes/auth.js';

/**
 * Builds the HTTP app without listening, so tests can inject requests.
 * src/index.ts adds the agent WebSocket channel and the listen call.
 */
export type AppDependencies = {
  /** One pooled database probe owned by the process. Required: see health.ts. */
  checkDatabase: () => Promise<boolean>;
  /**
   * The pool the authenticated routes read and write. Required: every account route needs it,
   * and an app built without one would answer 401 to a signed-in user instead of failing here.
   */
  database: Database;
  googleOAuth?: GoogleOAuth;
};

export async function buildApp(
  config: Config,
  dependencies: AppDependencies,
): Promise<FastifyInstance> {
  const app = Fastify({
    // Logs carry method, path, status and timing. Never a request body: bodies can carry
    // file content, and nothing from a user's machine belongs in a log.
    logger: { level: config.LOG_LEVEL },
    // Behind Caddy every connection comes from the proxy. Without this, request.ip is the
    // proxy's address and the rate limit would treat the whole internet as one caller.
    trustProxy: config.TRUST_PROXY,
  });

  await app.register(cors, {
    origin: [config.PUBLIC_BASE_URL],
    credentials: true,
  });

  await app.register(healthRoutes, { checkDatabase: dependencies.checkDatabase });
  await app.register(authRoutes, {
    config,
    database: dependencies.database,
    googleOAuth: dependencies.googleOAuth,
  });
  await app.register(deviceRoutes, { database: dependencies.database });
  await registerMcpRoute(app);

  return app;
}
