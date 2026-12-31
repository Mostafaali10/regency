import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { Database } from './db/client.js';
import type { Config } from './lib/config.js';
import { healthRoutes } from './http/routes/health.js';
import { metricsRoutes } from './http/routes/metrics.js';
import { increment, observe } from './lib/metrics.js';
import { deviceRoutes } from './http/routes/devices.js';
import { safetyRoutes } from './http/routes/safety.js';
import { clientRoutes } from './http/routes/clients.js';
import { operatorRoutes } from './http/routes/operator.js';
import { signupRoutes } from './http/routes/signup.js';
import { createPairingStore, type RedisCommands } from './lib/pairing-store.js';
import { RedisRateLimitStore, setRateLimitStore } from './lib/rate-limit.js';
import { createClient } from 'redis';
import { setPairingStore } from './lib/pairing-codes.js';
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
  /** Where log lines go. Tests pass a stream so they can read what was written. */
  logStream?: NodeJS.WritableStream;
};

export async function buildApp(
  config: Config,
  dependencies: AppDependencies,
): Promise<FastifyInstance> {
  const app = Fastify({
    // Logs carry method, route, status and timing. Never a request body, and never a URL: an
    // OAuth callback carries its code in the query string, and a query string is not ours to keep.
    logger: {
      level: config.LOG_LEVEL,
      ...(dependencies.logStream === undefined ? {} : { stream: dependencies.logStream }),
    },
    // Fastify's own request logging writes req.url, query string and all. One line of our own
    // says the same thing without it.
    disableRequestLogging: true,
    genReqId: () => randomUUID(),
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
      // C02: the message of an unexpected error can carry SQL parameters. The code and the
      // name are ours; the rest stays out of the log.
      request.log.error({ reqId: request.id, code: error.code, name: error.name }, 'unhandled error');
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

  // One line per request, built from fields we chose: the route template rather than the URL,
  // our own request id rather than the caller's query, a status rather than a message.
  app.addHook('onResponse', (request, reply) => {
    const route = request.routeOptions.url ?? 'unmatched';
    request.log.info(
      {
        reqId: request.id,
        method: request.method,
        route,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      },
      'request',
    );
    // The scrape does not count itself: a rate over requests would otherwise double every time
    // Prometheus looks, and the one route an operator watches would be the one that is wrong.
    if (route !== '/metrics') {
      increment('regency_http_requests_total', {
        method: request.method,
        route,
        status: String(reply.statusCode),
      });
      observe('regency_http_request_duration_ms', reply.elapsedTime, { route });
    }
  });

  await app.register(healthRoutes, { checkDatabase: dependencies.checkDatabase });
  await app.register(metricsRoutes, { token: config.METRICS_TOKEN });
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
  await app.register(clientRoutes, { config, database: dependencies.database, auth });
  await app.register(operatorRoutes, {
    config, database: dependencies.database, auth, getChannel: dependencies.getChannel ?? (() => null),
  });
  // Getting in: the landing page's waitlist form, the post-sign-in decision, and the waitlist
  // page's own standing. Registered next to the operator routes because the two ends of the same
  // line are one feature: somebody asks to join, and an operator lets them in.
  await app.register(signupRoutes, { config, database: dependencies.database, auth });

  await app.register(betterAuthRoutes, { config, database: dependencies.database, auth });
  await app.register(pairingRoutes, {
    config,
    database: dependencies.database,
    auth,
    googleOAuth: dependencies.googleOAuth,
  });
  await registerMcpRoute(app, {
    config,
    database: dependencies.database,
    auth,
    getChannel: dependencies.getChannel ?? (() => null),
  });

  // Pairing codes and the rate-limit counters live in Redis when the deployment has one, so two
  // processes see the same code and share one budget instead of one budget each.
  const pairingStore = await createPairingStore(config.REDIS_URL);
  setPairingStore(pairingStore);
  let limiterClient: ReturnType<typeof createClient> | null = null;
  if (config.REDIS_URL) {
    limiterClient = createClient({ url: config.REDIS_URL });
    limiterClient.on('error', () => undefined);
    await limiterClient.connect();
    setRateLimitStore(new RedisRateLimitStore(limiterClient as unknown as RedisCommands));
  }
  app.addHook('onClose', async () => {
    setRateLimitStore(null);
    if (limiterClient) {
      await limiterClient.quit();
    }
    await pairingStore.close();
  });

  return app;
}
