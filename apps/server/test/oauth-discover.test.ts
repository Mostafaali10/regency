import { afterAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { authOauthClientResource, authOauthResource } from '../src/db/auth-schema.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'oauth-discover-secret-0000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

afterAll(async () => { await app.close(); await database.close(); });

const mcpResource = config.MCP_BASE_URL + '/mcp';

describe('the OAuth surface a client discovers and registers against', () => {
  it('publishes authorization-server metadata under the auth base path', async () => {
    const meta = await app.inject({
      method: 'GET',
      url: '/api/auth/.well-known/oauth-authorization-server',
    });

    expect(meta.statusCode).toBe(200);
    const body = meta.json() as Record<string, string>;
    expect(body.issuer).toBe('http://localhost:3000/api/auth');
    expect(body.authorization_endpoint).toBe('http://localhost:3000/api/auth/oauth2/authorize');
    expect(body.token_endpoint).toBe('http://localhost:3000/api/auth/oauth2/token');
    expect(body.registration_endpoint).toBe('http://localhost:3000/api/auth/oauth2/register');
  });

  it('seeds the MCP resource the plugin is configured with', async () => {
    // The plugin seeds this row from its own `resources` option when the auth context
    // initialises. Registration below depends on it: the client-resource link is a foreign key
    // to `identifier`, so a seed that never lands turns every registration into a 500.
    const rows = await database.db
      .select()
      .from(authOauthResource)
      .where(eq(authOauthResource.identifier, mcpResource));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.disabled).toBe(false);
  });

  it('registers a public client and binds it to the MCP resource', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/oauth2/register',
      payload: {
        client_name: 'discovery',
        redirect_uris: ['http://127.0.0.1:8765/cb'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'openid profile email',
      },
    });

    expect(reg.statusCode, reg.body.slice(0, 300)).toBe(201);
    const client = reg.json() as { client_id?: string; token_endpoint_auth_method?: string };
    expect(client.client_id).toBeTruthy();
    expect(client.token_endpoint_auth_method).toBe('none');

    const links = await database.db
      .select()
      .from(authOauthClientResource)
      .where(
        and(
          eq(authOauthClientResource.clientId, client.client_id as string),
          eq(authOauthClientResource.resourceId, mcpResource),
        ),
      );

    expect(links).toHaveLength(1);
  });
});
