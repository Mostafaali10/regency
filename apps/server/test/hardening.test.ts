import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'hardening-session-secret-000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  // The development dashboard is a second allowed origin; production has one host and none.
  ALLOWED_ORIGINS: 'http://localhost:3001',
  LOG_LEVEL: 'silent',
});

const database = createDb(config.DATABASE_URL);
const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
});

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('requests that used to break the server', () => {
  it('answers 401, not 500, to a cookie it cannot decode', async () => {
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: 'regency_session=%E0%A4%A' },
    });
    expect(me.statusCode, me.body).toBe(401);

    const devices = await app.inject({
      method: 'GET',
      url: '/api/devices',
      headers: { cookie: 'anything=%ZZ; regency_session=abc' },
    });
    expect(devices.statusCode, devices.body).toBe(401);
  });

  it('answers 401 to a session token that does not exist', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: 'regency_session=not-a-real-token' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      code: 'E_UNAUTHENTICATED',
      message: 'Sign-in required.',
    });
  });

  it('refuses a write that comes from another origin', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/signout',
      headers: { origin: 'https://evil.example' },
    });
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toEqual({
      code: 'E_BAD_ORIGIN',
      message: 'Request origin is not allowed.',
    });
  });

  it.each([
    '/api/sessions/00000000-0000-4000-8000-000000000000/end',
    '/api/pause',
    '/api/operator/invitations',
    '/api/audit/export',
  ])('refuses a cross-origin cookie POST to %s before any route logic', async (url) => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: { origin: 'https://evil.example', cookie: 'better-auth.session_token=forged' },
      payload: {},
    });
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: 'E_BAD_ORIGIN' });
  });

  it('lets a write through from its own origin, and one with no origin at all', async () => {
    const sameOrigin = await app.inject({
      method: 'POST',
      url: '/api/auth/signout',
      headers: { origin: 'http://localhost:3000' },
    });
    // Past the origin gate: no session, so the route's own 401.
    expect(sameOrigin.statusCode, sameOrigin.body).toBe(401);

    const noOrigin = await app.inject({ method: 'POST', url: '/api/auth/signout' });
    expect(noOrigin.statusCode, noOrigin.body).toBe(401);

    const referer = await app.inject({
      method: 'POST',
      url: '/api/auth/signout',
      headers: { referer: 'http://localhost:3000/dashboard' },
    });
    expect(referer.statusCode, referer.body).toBe(401);
  });

  it('accepts a write from an origin listed in ALLOWED_ORIGINS', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/signout',
      headers: { origin: 'http://localhost:3001' },
    });
    // Past the origin gate: the route's own 401, not E_BAD_ORIGIN.
    expect(response.statusCode, response.body).toBe(401);
    expect(response.json()).toEqual({
      code: 'E_UNAUTHENTICATED',
      message: 'Sign-in required.',
    });
  });

  it('does not answer a GET differently for a foreign origin', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://evil.example' },
    });
    expect(response.statusCode).toBe(200);
  });

  it('returns a generic body when the database itself fails', async () => {
    // Nothing listens on port 1: every query throws.
    const broken = createDb('postgres://nobody:nobody@127.0.0.1:1/none');
    const brokenApp = await buildApp(config, {
      checkDatabase: async () => false,
      database: broken.db,
    });

    try {
      // /api/auth/me reads the sessions table directly, so a database that refuses every
      // connection reaches the error handler. The device routes would answer 401 first, because
      // better-auth treats an unreachable database as "no session" - which is the right answer
      // for a caller but would test nothing here.
      const response = await brokenApp.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: 'regency_session=abc' },
      });
      expect(response.statusCode, response.body).toBe(500);
      expect(response.json()).toEqual({
        code: 'E_INTERNAL',
        message: 'Something went wrong on our side.',
      });
      // The point of the handler: no SQL, no driver text, no parameters in the body.
      expect(response.body.toLowerCase()).not.toContain('select');
      expect(response.body.toLowerCase()).not.toContain('insert');
      expect(response.body).not.toContain('ECONNREFUSED');
      expect(response.body).not.toContain('127.0.0.1');
    } finally {
      await brokenApp.close();
      await broken.close();
    }
  });
});

describe('rate limit on the MCP endpoint', () => {
  it('refuses a caller that keeps going after the minute budget is spent', async () => {
    // Keyed by credential, and this suite has its own app, so the token below gets a budget of its
    // own. The 121st request is the one that must be refused, before any OAuth check runs.
    const call = () =>
      app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: 'Bearer hardening-rate-limit-token' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });

    let last = await call();
    for (let i = 0; i < 120; i += 1) {
      last = await call();
    }

    expect(last.statusCode, last.body).toBe(429);
    expect(last.headers['retry-after']).toBe('60');
    expect(last.json()).toMatchObject({ code: 'E_RATE_LIMITED' });
  });
});

