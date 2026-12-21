import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { Config } from './lib/config.js';
import type { Database } from './db/client.js';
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
  database?: Database;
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
  });

  await app.register(cors, {
    origin: [config.PUBLIC_BASE_URL],
    credentials: true,
  });

  await app.register(healthRoutes, { checkDatabase: dependencies.checkDatabase });
  if (dependencies.database) {
    await app.register(authRoutes, {
      config,
      database: dependencies.database,
      googleOAuth: dependencies.googleOAuth,
    });
    await app.register(deviceRoutes, { database: dependencies.database });
  } else {
    await app.register(deviceRoutes);
  }
  await registerMcpRoute(app);

  return app;
}
