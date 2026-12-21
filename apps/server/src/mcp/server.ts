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
 * a hang. Every call is authenticated with a bearer token, mapped to one device, and turned into a
 * channel `request`.
 *
 * The token is a single test token from the environment, not OAuth. OAuth is the next step (D16);
 * this exists so a real call can be made and seen before the authorization server is built.
 * Without the token set, the endpoint answers 501 exactly as it did before, so an unconfigured
 * deployment cannot be mistaken for a working one.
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
 * What the test token is allowed to do. A real token carries its own scopes (D16); this one is
 * read-only on purpose, so the only tools it can reach are the ones that change nothing.
 */
const TOKEN_SCOPES = ['read'] as const;

function rpcError(id: JsonRpcId, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function rpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

/** The bearer token a request carried, or null. */
function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header || !header.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  return header.slice('bearer '.length).trim() || null;
}

export async function registerMcpRoute(app: FastifyInstance, options: McpOptions): Promise<void> {
  const { config } = options;

  const testToken = config.MCP_TEST_TOKEN;
  const testDeviceId = config.MCP_TEST_DEVICE_ID;

  const unauthorized = (reply: FastifyReply): FastifyReply =>
    reply
      .code(401)
      // A client finds its authorization server from this metadata URL.
      .header(
        'www-authenticate',
        `Bearer resource_metadata="${config.MCP_BASE_URL}/.well-known/oauth-protected-resource"`,
      )
      .send({ error: { code: 'E_UNAUTHENTICATED', message: 'A bearer token is required.' } });

  app.post('/mcp', async (request, reply) => {
    // The test token is one shared credential for one device. It exists to see a call before OAuth
    // does, and it must never be a way into a production deployment.
    if (config.NODE_ENV === 'production' && testToken) {
      return reply.code(501).send({
        error: {
          code: 'E_NOT_IMPLEMENTED',
          message: 'The MCP endpoint needs OAuth in production; the test token is refused here.',
        },
      });
    }

    if (!testToken || !testDeviceId) {
      return reply.code(501).send({
        error: {
          code: 'E_NOT_IMPLEMENTED',
          message: 'The MCP endpoint is not configured on this deployment yet.',
        },
      });
    }

    if (bearerToken(request) !== testToken) {
      return unauthorized(reply);
    }

    const body = request.body as JsonRpcRequest | undefined;
    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      return reply.code(400).send(rpcError(body?.id ?? null, -32600, 'Not a JSON-RPC 2.0 request.'));
    }

    const id = body.id ?? null;

    switch (body.method) {
      case 'initialize':
        return reply.send(
          rpcResult(id, {
            protocolVersion: SUPPORTED_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'regency', version: '0.1.0' },
          }),
        );

      // A notification: JSON-RPC says no response, and the transport wants 202 with no body.
      case 'notifications/initialized':
        return reply.code(202).send();

      case 'ping':
        return reply.send(rpcResult(id, {}));

      case 'tools/list':
        return reply.send(
          rpcResult(id, {
            // Only what this token could actually call. Listing fs_write to a read-only token
            // offers a tool that is guaranteed to fail, which reads as a broken server.
            tools: BETA_TOOLS.filter((tool) => (TOKEN_SCOPES as readonly string[]).includes(tool.scope)).map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: z.toJSONSchema(tool.input, { io: 'input' }),
            })),
          }),
        );

      case 'tools/call': {
        const params = body.params ?? {};
        const name = typeof params.name === 'string' ? params.name : '';
        const tool = getTool(name);

        if (!tool) {
          // -32602 is "invalid params"; an unknown tool is exactly that, not a server fault.
          return reply.send(rpcError(id, -32602, `There is no tool named '${name}'.`));
        }

        if (!(TOKEN_SCOPES as readonly string[]).includes(tool.scope)) {
          return reply.send(rpcError(id, -32602, `This token may not call ${name}.`));
        }

        const parsed = tool.input.safeParse(params.arguments ?? {});
        if (!parsed.success) {
          const detail = parsed.error.issues
            .map((issue) => issue.path.join('.') || issue.message)
            .join(', ');
          return reply.send(rpcError(id, -32602, `Arguments for ${name} are not valid: ${detail}`));
        }

        const channel = options.getChannel();
        if (!channel) {
          return reply.send(rpcError(id, -32603, 'The agent channel is not running.'));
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

          return reply.send(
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
          return reply.send(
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
        return reply.send(rpcError(id, -32601, `Unknown method '${body.method}'.`));
    }
  });
}
