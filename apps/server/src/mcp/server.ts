import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { requireMcpAuth } from '@better-auth/mcp';
import { z } from 'zod';
import { BETA_TOOLS, getTool } from '@regency/mcp-tools';
import type { Database } from '../db/client.js';
import { accounts, devices } from '../db/schema.js';
import type { createAuth } from '../lib/auth.js';
import type { Config } from '../lib/config.js';
import { Scope, can } from '../policy/scopes.js';
import type { AgentChannel } from '../ws/channel.js';

/** The auth instance buildApp created: the same one every other route reads. */
type Auth = ReturnType<typeof createAuth>;

/**
 * The MCP endpoint AI clients connect to.
 *
 * This speaks JSON-RPC 2.0 over POST, which is what the streamable HTTP transport uses for
 * requests; there is no SSE stream yet, so a client that opens one gets a plain error rather than
 * a hang.
 *
 * The handler is a `Request -> Response` function rather than a Fastify handler on purpose: that
 * is the shape @better-auth/mcp's `requireMcpAuth` wraps, and the OAuth work (D18) needs the
 * request to pass through it before a single line of JSON-RPC runs. Fastify reaches it through
 * `registerMcpRoute` at the bottom of this file.
 *
 * Two credentials reach it. A real caller arrives with an OAuth access token, and `requireMcpAuth`
 * verifies that token before a line of JSON-RPC runs: signature against the auth server's JWKS,
 * issuer, expiry, and an audience that has to name this endpoint. The development test token is
 * still accepted, for the agent and the test suite, and only outside production.
 */

export interface McpOptions {
  config: Config;
  database: Database;
  /** The agent channel, once index.ts has attached it. Null before that. */
  getChannel: () => AgentChannel | null;
}

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
};

const SUPPORTED_PROTOCOL_VERSION = '2025-06-18';

/**
 * What the test token is allowed to do. A real token carries its own scopes (D18); this one is
 * read-only on purpose, so the only tools it can reach are the ones that change nothing.
 */
const TOKEN_SCOPES = ['read'] as const;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function rpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * The idempotency key a client attached to this call, if it attached one.
 *
 * MCP carries per-call metadata in params._meta; a client that wants a retry to be safe puts a
 * stable key there. Nothing is invented when it is absent: a made-up key would defeat the device
 * journal rather than help it.
 */
function idempotencyKey(params: Record<string, unknown>): string | null {
  const meta = params._meta as { idempotencyKey?: unknown } | undefined;
  const key = meta?.idempotencyKey;
  return typeof key === 'string' && key.trim().length > 0 ? key : null;
}

function rpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

/** The bearer token a request carried, or null. */
function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header || !header.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  return header.slice('bearer '.length).trim() || null;
}

/**
 * The JSON-RPC handler itself, as a web handler.
 *
 * Everything it needs about the caller arrives as arguments, so the day the credential changes
 * from a shared test token to an OAuth access token, this function does not change: only what
 * fills `caller` does.
 */
/** Who is calling, and what that caller may do. Filled by the credential, never by the body. */
export interface McpCaller {
  /** The device this caller's tools run on. */
  deviceId: string;
  /** Tool scopes the credential carries. */
  scopes: readonly Scope[];
}

export type McpRequestHandler = (request: Request, caller: McpCaller) => Promise<Response>;

/**
 * The JSON-RPC handler. It trusts the `caller` it is given, so it must only ever be reached
 * through something that established one: the OAuth wrapper below, or the development token.
 */
export function createJsonRpcHandler(options: McpOptions): McpRequestHandler {
  return async (request: Request, caller: McpCaller): Promise<Response> => {
    let body: JsonRpcRequest | undefined;
    try {
      body = (await request.json()) as JsonRpcRequest;
    } catch {
      body = undefined;
    }

    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      return json(rpcError(body?.id ?? null, -32600, 'Not a JSON-RPC 2.0 request.'));
    }

    const id = body.id ?? null;

    switch (body.method) {
      case 'initialize':
        return json(
          rpcResult(id, {
            protocolVersion: SUPPORTED_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'regency', version: '0.1.0' },
          }),
        );

      // A notification: JSON-RPC says no response, and the transport wants 202 with no body.
      case 'notifications/initialized':
        return new Response(null, { status: 202 });

      case 'ping':
        return json(rpcResult(id, {}));

      case 'tools/list':
        return json(
          rpcResult(id, {
            // Only what this token could actually call. Listing fs_write to a read-only token
            // offers a tool that is guaranteed to fail, which reads as a broken server.
            tools: BETA_TOOLS.filter((tool) => can(caller.scopes, tool.name)).map(
              (tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: z.toJSONSchema(tool.input, { io: 'input' }),
              }),
            ),
          }),
        );

      case 'tools/call': {
        const params = body.params ?? {};
        const name = typeof params.name === 'string' ? params.name : '';
        const tool = getTool(name);

        if (!tool) {
          // -32602 is "invalid params"; an unknown tool is exactly that, not a server fault.
          return json(rpcError(id, -32602, `There is no tool named '${name}'.`));
        }

        if (!can(caller.scopes, tool.name)) {
          return json(rpcError(id, -32602, `This token may not call ${name}.`));
        }

        const parsed = tool.input.safeParse(params.arguments ?? {});
        if (!parsed.success) {
          const detail = parsed.error.issues
            .map((issue) => issue.path.join('.') || issue.message)
            .join(', ');
          return json(rpcError(id, -32602, `Arguments for ${name} are not valid: ${detail}`));
        }

        const channel = options.getChannel();
        if (!channel) {
          return json(rpcError(id, -32603, 'The agent channel is not running.'));
        }

        try {
          const answer = await channel.request(caller.deviceId, {
            tool: name,
            args: parsed.data as Record<string, unknown>,
            // The idempotency key the device journals before any side effect.
            // A client that retries a call it never heard back on sends the same key, and the
            // device journal refuses a repeated action id, so the retry is refused instead of
            // writing a second time. Without a key there is nothing to deduplicate on.
            actionId: idempotencyKey(params) ?? randomUUID(),
            // The scopes the credential carried, not the ones the tool would like.
            scopes: [...caller.scopes],
          });

          return json(
            rpcResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(answer.ok ? answer.result : { error: answer.error }),
                },
              ],
              isError: !answer.ok,
            }),
          );
        } catch (error) {
          // The device dropped, timed out, or refused the scope. That is a tool failure the
          // client can act on, not a broken server, so it comes back inside the result.
          return json(
            rpcResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    error: {
                      code: (error as { code?: string }).code ?? 'E_INTERNAL',
                      message: (error as Error).message,
                    },
                  }),
                },
              ],
              isError: true,
            }),
          );
        }
      }

      default:
        return json(rpcError(id, -32601, `Unknown method '${body.method}'.`));
    }
  };
}

/** The MCP path. One constant, so the route and the discovery metadata cannot disagree. */
export const MCP_PATH = '/mcp';

/** Turn a Fastify request into the web Request the handler expects. */
export function toWebRequest(request: FastifyRequest, base: string): Request {
  const url = new URL(request.url, base);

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

  return new Request(url, { method, headers, body });
}

/** Copy a web Response back onto a Fastify reply. */
export async function fromWebResponse(
  response: Response,
  reply: FastifyReply,
): Promise<FastifyReply> {
  reply.code(response.status);

  response.headers.forEach((value, name) => {
    if (name.toLowerCase() !== 'set-cookie') {
      reply.header(name, value);
    }
  });

  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    reply.header('set-cookie', cookies);
  }

  const payload = Buffer.from(await response.arrayBuffer());
  return reply.send(payload.length > 0 ? payload : null);
}

/**
 * The development token, as a caller.
 *
 * One shared secret for one device, refused in production, kept for the agent and the test suite
 * so the JSON-RPC layer can be exercised without a browser. It is read-only on purpose.
 */
export function createMcpHandler(options: McpOptions): (request: Request) => Promise<Response> {
  const handler = createJsonRpcHandler(options);
  const { config } = options;

  return async (request: Request): Promise<Response> => {
    if (config.NODE_ENV === 'production' && config.MCP_TEST_TOKEN) {
      return json(
        {
          error: {
            code: 'E_NOT_IMPLEMENTED',
            message: 'The MCP endpoint needs OAuth in production; the test token is refused here.',
          },
        },
        501,
      );
    }

    if (!config.MCP_TEST_TOKEN || !config.MCP_TEST_DEVICE_ID) {
      return json(
        {
          error: {
            code: 'E_NOT_IMPLEMENTED',
            message: 'The MCP endpoint is not configured on this deployment yet.',
          },
        },
        501,
      );
    }

    if (bearerToken(request) !== config.MCP_TEST_TOKEN) {
      return new Response(
        JSON.stringify({ error: { code: 'E_UNAUTHENTICATED', message: 'A bearer token is required.' } }),
        {
          status: 401,
          headers: {
            'content-type': 'application/json',
            // A client finds its authorization server from this metadata URL.
            'www-authenticate': `Bearer resource_metadata="${config.MCP_BASE_URL}/.well-known/oauth-protected-resource"`,
          },
        },
      );
    }

    return handler(request, { deviceId: config.MCP_TEST_DEVICE_ID, scopes: TOKEN_SCOPES });
  };
}

/** The claims of a verified access token that this endpoint reads. */
type AccessTokenClaims = { sub?: string; scope?: string; client_id?: string };

/** Our tool scopes, as they would appear in a token's `scope` claim. */
const TOOL_SCOPES: readonly Scope[] = [Scope.Read, Scope.Write, Scope.Execute];

/**
 * The scopes a token actually carries.
 *
 * A token that never asked for a tool scope still has to work: an MCP client's default request is
 * `openid profile email`, and refusing that would make every client fail at the last step. Read is
 * the floor; `write` is only ever what the token asked for.
 */
function scopesFromClaims(claims: AccessTokenClaims): readonly Scope[] {
  const granted = (claims.scope ?? '').split(/\s+/).filter(Boolean);
  const ours = granted.filter((scope): scope is Scope => TOOL_SCOPES.some((known) => known === scope));
  return ours.length > 0 ? ours : [Scope.Read];
}

/** The active device this person's tools should run on: the one seen most recently. */
export async function devicesForAuthUser(
  database: Database,
  authUserId: string,
): Promise<string[]> {
  const rows = await database
    .select({ id: devices.id })
    .from(devices)
    .innerJoin(accounts, eq(devices.accountId, accounts.id))
    .where(
      and(
        eq(accounts.authUserId, authUserId),
        // A suspended account keeps its rows but stops working: the device is only reachable
        // while the account behind it is active.
        eq(accounts.status, 'active'),
        eq(devices.status, 'active'),
        isNull(devices.revokedAt),
      ),
    )
    .orderBy(desc(devices.lastSeen))
    .limit(5);
  return rows.map((row) => row.id);
}

/**
 * The endpoint as the product uses it: an OAuth access token, verified before any JSON-RPC runs,
 * then mapped to the person's own device and the scopes the token carries.
 */
export function createOAuthMcpHandler(
  auth: Auth,
  options: McpOptions,
): (request: Request) => Promise<Response> {
  const handler = createJsonRpcHandler(options);
  const { config, database } = options;
  const resource = `${config.MCP_BASE_URL}/mcp`;
  const devToken = createMcpHandler(options);

  // The cast is the same version skew as the plugin array in lib/auth.ts: @better-auth/mcp types
  // its auth argument against its own copy of the core type, and the runtime object is the same.
  const verified = requireMcpAuth(
    auth as unknown as Parameters<typeof requireMcpAuth>[0],
    async (request: Request, claims: AccessTokenClaims) => {
      const authUserId = claims.sub;
      if (!authUserId) {
        return json({ error: { code: 'E_UNAUTHENTICATED', message: 'The token names no user.' } }, 401);
      }
      const candidates = await devicesForAuthUser(database, authUserId);
      if (candidates.length === 0) {
        return json(
          {
            error: {
              code: 'E_NO_DEVICE',
              message: 'No approved device is paired to this account yet.',
            },
          },
          409,
        );
      }
      // A stored device can be switched off, and its row does not say so. Prefer one that holds a
      // socket right now, and fall back to the most recently seen: the call then fails with
      // E_DEVICE_OFFLINE from the channel, which is a truthful answer, rather than silently
      // routing to a machine that is not there.
      const channel = options.getChannel();
      const deviceId = candidates.find((id) => channel?.isConnected(id)) ?? candidates[0]!;
      return handler(request, { deviceId, scopes: scopesFromClaims(claims) });
    },
    { resource },
  );

  return async (request: Request): Promise<Response> => {
    // The shared development token answers first, and only where it is allowed to exist.
    if (
      config.NODE_ENV !== 'production' &&
      config.MCP_TEST_TOKEN &&
      bearerToken(request) === config.MCP_TEST_TOKEN
    ) {
      return devToken(request);
    }
    return verified(request);
  };
}

export async function registerMcpRoute(
  app: FastifyInstance,
  options: McpOptions & { auth: Auth },
): Promise<void> {
  const handler = createOAuthMcpHandler(options.auth, options);

  app.post(MCP_PATH, async (request, reply) =>
    fromWebResponse(await handler(toWebRequest(request, options.config.PUBLIC_BASE_URL)), reply),
  );
}
