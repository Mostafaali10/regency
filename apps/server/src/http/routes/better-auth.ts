import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '../../db/client.js';
import { consentDevice, type Auth } from '../../lib/auth.js';
import type { Config } from '../../lib/config.js';

/**
 * better-auth's endpoints, mounted on Fastify.
 *
 * better-auth speaks the web-standard Request/Response pair, so this is a bridge and nothing
 * more: build the Request from the Fastify one, hand it over, copy the answer back. The rules it
 * enforces (state, PKCE, cookies, the OAuth 2.1 endpoints the MCP plugin adds) stay inside the
 * library, which is the point of D18.
 *
 * Two details that are easy to get wrong:
 * - the OAuth token endpoint posts `application/x-www-form-urlencoded`, and Fastify answers 415
 *   to a content type it has no parser for, so the raw body is kept as text and passed through
 *   untouched. Re-serialising it as JSON would break the token exchange.
 * - `set-cookie` is a list, not a header with commas in it. Fastify needs the array form, or a
 *   second cookie is silently lost.
 */
export async function betterAuthRoutes(
  app: FastifyInstance,
  options: { config: Config; database: Database; auth: Auth },
): Promise<void> {
  const { config, auth } = options;

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_request, body, done) => done(null, body),
  );

  const bridge = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const url = new URL(request.url, config.PUBLIC_BASE_URL);

    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const entry of value) {
          headers.append(name, entry);
        }
      } else {
        headers.set(name, String(value));
      }
    }

    const method = request.method.toUpperCase();
    let body: string | undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      if (typeof request.body === 'string') {
        body = request.body;
      } else if (request.body !== undefined && request.body !== null) {
        body = JSON.stringify(request.body);
      }
    }

    const handle = () => auth.handler(new Request(url, { method, headers, body }));
    const selected = (request.body as { device_id?: unknown } | undefined)?.device_id;
    const response = method === 'POST' && url.pathname === '/api/auth/oauth2/consent'
      ? await consentDevice.run(typeof selected === 'string' ? selected : '', handle)
      : await handle();

    // Better Auth can return success and clear cookies after a failed session
    // delete. Check the original cookie before forwarding either to the client.
    if (method === 'POST' && url.pathname === '/api/auth/sign-out' && response.ok) {
      const confirmed = await auth.api.getSession({
        headers, query: { disableCookieCache: true, disableRefresh: true },
      }).then(session => session === null, () => false);
      if (!confirmed) {
        return reply.code(503).send({ code: 'E_SIGN_OUT_UNCONFIRMED', message: 'Could not confirm sign-out.' });
      }
    }

    reply.code(response.status);
    // The consent screen is a page of the web app. In a deployment one origin serves both, so the
    // provider's own /consent redirect lands on the page; when the dashboard runs on its own port
    // during development it lands on the API and answers 404. WEB_BASE_URL names that other origin.
    const webBase = config.WEB_BASE_URL?.replace(/\/$/, '');
    const consentPrefix = config.PUBLIC_BASE_URL.replace(/\/$/, '') + '/consent';
    response.headers.forEach((value, name) => {
      if (name.toLowerCase() === 'set-cookie') {
        return;
      }
      const consentPath = '/consent';
      const relative = value.startsWith(consentPrefix)
        ? value.slice(consentPrefix.length)
        : value.startsWith(consentPath) ? value.slice(consentPath.length) : null;
      const target = name.toLowerCase() === 'location' && webBase && relative !== null
        ? webBase + consentPath + relative
        : value;
      reply.header(name, target);
    });

    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) {
      reply.header('set-cookie', cookies);
    }

    const payload = Buffer.from(await response.arrayBuffer());
    return reply.send(payload.length > 0 ? payload : null);
  };

  app.route({ method: ['GET', 'POST'], url: '/api/auth/*', handler: bridge });

  // Discovery does not live under the auth base path: an MCP client asks the resource's own host
  // for /.well-known/oauth-protected-resource before it has any token, and RFC 8414 metadata sits
  // at the well-known root as well. Both are the same handler, so there is one implementation of
  // what the server says about itself.
  app.route({ method: ['GET'], url: '/.well-known/*', handler: bridge });
}
