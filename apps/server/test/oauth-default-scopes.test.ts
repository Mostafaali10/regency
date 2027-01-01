import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'scope-session-secret-000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'error',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, { checkDatabase: () => database.ping(), database: database.db });

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('A01: a client that registers without naming scopes still gets the tool scopes', () => {
  it('registers with read, write and execute by default', async () => {
    const answer = await app.inject({
      method: 'POST',
      url: '/api/auth/oauth2/register',
      payload: {
        client_name: 'Default Scope Connector',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    });
    expect([200, 201], answer.body).toContain(answer.statusCode);
    const registered = JSON.parse(answer.body) as { scope?: string };
    const scopes = (registered.scope ?? '').split(/\s+/).filter(Boolean);
    // The consent page can only show what the client asked for, and the token can only carry
    // what consent recorded, so a missing default here means every call answers 403.
    expect(scopes).toContain('devices.read');
    expect(scopes).toContain('devices.control');
    // D30: `fs.admin` is a device grant, never a token scope.
    expect(scopes).not.toContain('fs.admin');
  });
});
