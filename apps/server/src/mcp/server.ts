import type { FastifyInstance } from 'fastify';

/**
 * The MCP endpoint AI clients connect to.
 *
 * TODO(regency): wire the MCP transport here (streamable HTTP: JSON-RPC over POST plus SSE),
 * validate the OAuth token on every call, map a JSON-RPC tools/call onto a channel `request`,
 * and return 401 with a WWW-Authenticate header pointing at the protected-resource metadata.
 *
 * TODO(regency): publish /.well-known/oauth-protected-resource and
 * /.well-known/oauth-authorization-server before any client can connect.
 *
 * Until the transport exists this answers 501 on purpose: a stub that pretended to speak
 * MCP would fail later and in a way that looks like a client problem.
 */
export async function registerMcpRoute(app: FastifyInstance): Promise<void> {
  app.post('/mcp', async (_request, reply) => {
    return reply.code(501).send({
      error: {
        code: 'E_NOT_IMPLEMENTED',
        message: 'The MCP transport is not wired yet.',
      },
    });
  });
}
