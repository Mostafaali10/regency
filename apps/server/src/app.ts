import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { Config } from './lib/config.js';
import { healthRoutes } from './http/routes/health.js';
import { deviceRoutes } from './http/routes/devices.js';
import { registerMcpRoute } from './mcp/server.js';

/**
 * Builds the HTTP app without listening, so tests can inject requests.
 * src/index.ts adds the agent WebSocket channel and the listen call.
 */
export type AppDependencies = {
  /** One pooled database probe owned by the process. Required: see health.ts. */
  checkDatabase: () => Promise<boolean>;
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
  await app.register(deviceRoutes);
  await registerMcpRoute(app);

  return app;
}
