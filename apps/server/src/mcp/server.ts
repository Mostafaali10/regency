import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BETA_TOOLS, getTool } from '@regency/mcp-tools';
import type { Database } from '../db/client.js';
import type { Config } from '../lib/config.js';
import type { AgentChannel } from '../ws/channel.js';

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
 * Today the only credential is the development test token: one shared secret for one device,
 * refused in production. OAuth replaces it, and the shape above is what makes that a small
 * change instead of a rewrite.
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
export function createMcpHandler(options: McpOptions): (request: Request) => Promise<Response> {
  const { config } = options;
  const testToken = config.MCP_TEST_TOKEN;
  const testDeviceId = config.MCP_TEST_DEVICE_ID;

  return async (request: Request): Promise<Response> => {
    // The test token is one shared credential for one device. It exists to see a call before OAuth
    // does, and it must never be a way into a production deployment.
    if (config.NODE_ENV === 'production' && testToken) {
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

    if (!testToken || !testDeviceId) {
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

    if (bearerToken(request) !== testToken) {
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
            tools: BETA_TOOLS.filter((tool) => (TOKEN_SCOPES as readonly string[]).includes(tool.scope)).map(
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

        if (!(TOKEN_SCOPES as readonly string[]).includes(tool.scope)) {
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
          const answer = await channel.request(testDeviceId, {
            tool: name,
            args: parsed.data as Record<string, unknown>,
            // The idempotency key the device journals before any side effect.
            actionId: randomUUID(),
            // A token carries scopes; this one is a read-only test token on purpose.
            scopes: ['read'],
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

export async function registerMcpRoute(app: FastifyInstance, options: McpOptions): Promise<void> {
  const handler = createMcpHandler(options);

  app.post(MCP_PATH, async (request, reply) =>
    fromWebResponse(await handler(toWebRequest(request, options.config.PUBLIC_BASE_URL)), reply),
  );
}
