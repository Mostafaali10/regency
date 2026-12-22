import { createHash, randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { invitedEmails } from '../src/db/schema.js';
import { hashEmail } from '../src/lib/accounts.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'oauth-round-trip-secret-0000000000',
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

function jar(): { absorb: (cookies: string | string[] | undefined) => void; header: () => string } {
  const store = new Map<string, string>();
  return {
    absorb(cookies) {
      const list = cookies === undefined ? [] : Array.isArray(cookies) ? cookies : [cookies];
      for (const raw of list) {
        const pair = raw.split(';')[0] ?? '';
        const at = pair.indexOf('=');
        if (at > 0) store.set(pair.slice(0, at), pair.slice(at + 1));
      }
    },
    header() {
      return [...store].map(([name, value]) => name + '=' + value).join('; ');
    },
  };
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('a client walks the whole OAuth flow and gets a token', () => {
  it('registers, authorizes with PKCE, consents, and exchanges the code', async () => {
    const email = 'oauth-flow-' + Date.now() + '@example.test';
    await database.db.insert(invitedEmails).values({ emailHash: hashEmail(email) });
    const password = 'oauth-flow-password-123456';

    const signUp = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: { email, password, name: 'OAuth Flow' },
    });
    expect([200, 422], signUp.body).toContain(signUp.statusCode);

    const signedIn = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      payload: { email, password },
    });
    expect(signedIn.statusCode, signedIn.body).toBe(200);

    const cookies = jar();
    cookies.absorb(signedIn.headers['set-cookie']);

    const redirectUri = 'http://127.0.0.1:8765/cb';
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/oauth2/register',
      payload: {
        client_name: 'round trip',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'openid profile email',
      },
    });
    expect(reg.statusCode, reg.body.slice(0, 300)).toBe(201);
    const clientId = (reg.json() as { client_id: string }).client_id;

    const verifier = base64url(randomBytes(32));
    const challenge = base64url(createHash('sha256').update(verifier).digest());

    const authorizeUrl =
      '/api/auth/oauth2/authorize?' +
      new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid profile email',
        state: 'state-123',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        resource: mcpResource,
      }).toString();

    const authorize = await app.inject({
      method: 'GET',
      url: authorizeUrl,
      headers: { cookie: cookies.header() },
    });
    cookies.absorb(authorize.headers['set-cookie']);
    console.log('AUTHORIZE', authorize.statusCode, String(authorize.headers.location ?? '').slice(0, 200));

    // The authorize step carries the OAuth query forward in the consent page's URL, so the
    // consent call has to arrive with the same query or it has no request to consent to.
    const consentPath = String(authorize.headers.location ?? '');
    const consentQuery = consentPath.includes('?') ? consentPath.slice(consentPath.indexOf('?')) : '';
    const consent = await app.inject({
      method: 'POST',
      url: '/api/auth/oauth2/consent' + consentQuery,
      headers: { cookie: cookies.header(), 'content-type': 'application/json' },
      payload: { accept: true, oauth_query: consentQuery.replace(/^\?/, '') },
    });
    cookies.absorb(consent.headers['set-cookie']);
    // The consent endpoint answers with JSON: the redirect it would have sent, code included.
    const consentBody = consent.json() as { redirect?: boolean; url?: string };
    const consentLocation = String(consentBody.url ?? consent.headers.location ?? '');
    console.log('CONSENT', consent.statusCode, consentLocation.slice(0, 200), consent.body.slice(0, 200));

    expect(consent.statusCode, consent.body.slice(0, 300)).toBeLessThan(400);
    const location = new URL(consentLocation || 'http://127.0.0.1:8765/cb');
    const code = location.searchParams.get('code');
    expect(code, 'no authorization code in ' + consentLocation).toBeTruthy();

    const token = await app.inject({
      method: 'POST',
      url: '/api/auth/oauth2/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code as string,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
      }).toString(),
    });
    console.log('TOKEN', token.statusCode, token.body.slice(0, 300));
    expect(token.statusCode, token.body.slice(0, 300)).toBe(200);
    const issued = token.json() as { access_token?: string; token_type?: string };
    expect(issued.access_token).toBeTruthy();
    expect(issued.token_type).toBe('Bearer');
  });
});
