import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { Database } from './db/client.js';
import type { Config } from './lib/config.js';
import { healthRoutes } from './http/routes/health.js';
import { deviceRoutes } from './http/routes/devices.js';
import { safetyRoutes } from './http/routes/safety.js';
import { passkeyRoutes } from './http/routes/passkeys.js';
import { updateRoutes } from './http/routes/updates.js';
import { registerMcpRoute } from './mcp/server.js';
import type { AgentChannel } from './ws/channel.js';
import { authRoutes, type GoogleOAuth } from './http/routes/auth.js';
import { pairingRoutes } from './http/routes/pairing.js';
import { betterAuthRoutes } from './http/routes/better-auth.js';
import { createAuth } from './lib/auth.js';

/** Methods that change state. A browser sends Origin on all of them cross-site. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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
  /**
   * The agent channel, once src/index.ts has attached it. A getter rather than the channel
   * itself because the channel needs app.server, which only exists after buildApp returns.
   */
  getChannel?: () => AgentChannel | null;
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

  /**
   * CSRF, per the plan (2.2): every write request must come from our own origin.
   *
   * A browser always attaches Origin to a cross-site write, so a mismatch is the attack and is
   * refused. A request with no Origin at all is not a browser making a cross-site call, and the
   * agent and any other non-browser client authenticate without ambient cookies, so it is
   * allowed. Rejecting those would break P2's device endpoints for no security gain.
   */
  const allowedOrigins = new Set([config.PUBLIC_BASE_URL, ...config.ALLOWED_ORIGINS]);

  app.addHook('onRequest', async (request, reply) => {
    if (!WRITE_METHODS.has(request.method)) {
      return;
    }
    const origin = request.headers.origin;
    const referer = request.headers.referer;
    let claimed: string | undefined;
    if (origin) {
      claimed = origin;
    } else if (referer) {
      try {
        claimed = new URL(referer).origin;
      } catch {
        claimed = undefined;
      }
    }
    if (claimed === undefined) {
      return;
    }
    if (!allowedOrigins.has(claimed)) {
      return reply.code(403).send({
        code: 'E_BAD_ORIGIN',
        message: 'Request origin is not allowed.',
      });
    }
  });

  /**
   * One error shape for everything unhandled. The default handler puts the thrown message in the
   * body, and for a database error that message is the SQL plus its parameters: schema details,
   * ciphertext and hashes, handed to whoever triggered it. The client gets a code; the log gets
   * the error.
   */
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'unhandled error');
      return reply.code(500).send({
        code: 'E_INTERNAL',
        message: 'Something went wrong on our side.',
      });
    }
    return reply.code(status).send({
      code: error.code ?? 'E_BAD_REQUEST',
      message: error.message,
    });
  });

  await app.register(healthRoutes, { checkDatabase: dependencies.checkDatabase });
  // One auth instance per app: the routes below hand it to each other rather than each building
  // its own, so a session created by one is the session the other reads.
  const auth = createAuth(config, dependencies.database);

  await app.register(authRoutes, {
    config,
    auth,
    database: dependencies.database,
    googleOAuth: dependencies.googleOAuth,
  });

  await app.register(deviceRoutes, {
    database: dependencies.database,
    config,
    auth,
    getChannel: dependencies.getChannel ?? (() => null),
  });
  // better-auth serves /api/auth/*: sign-in, sessions, and the OAuth 2.1 endpoints the MCP
  // plugin adds. The handwritten Google routes above keep their own paths until the pairing
  // flow moves onto better-auth's session (D18), so both can be tested side by side.
  await app.register(updateRoutes, { config });
  await app.register(passkeyRoutes, {
    database: dependencies.database,
    config,
    auth,
  });
  await app.register(safetyRoutes, {
    database: dependencies.database,
    config,
    auth,
  });
  await app.register(betterAuthRoutes, { config, database: dependencies.database, auth });
  await app.register(pairingRoutes, {
    config,
    database: dependencies.database,
    googleOAuth: dependencies.googleOAuth,
  });
  await registerMcpRoute(app, {
    config,
    database: dependencies.database,
    auth,
    getChannel: dependencies.getChannel ?? (() => null),
  });

  return app;
}
