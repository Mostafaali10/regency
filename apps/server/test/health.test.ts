import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://regency:test@localhost:5432/regency_test',
  SESSION_SECRET: 'test-session-secret-000000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'silent',
});

// The pool opens no connection until it is queried, so building the app needs no server here.
const database = createDb(config.DATABASE_URL);

const app = await buildApp(config, {
  checkDatabase: async () => true,
  database: database.db,
});

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('GET /api/health', () => {
  it('R04 local health and readiness have no release file and never echo configuration', async () => {
    for (const url of ['/api/health', '/api/health/ready']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.headers['x-regency-revision']).toBe('unknown');
      expect(response.body).not.toContain(config.DATABASE_URL);
      expect(response.body).not.toContain(config.SESSION_SECRET);
    }
  });

  it('answers 200 with ok and a version', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, version: expect.any(String) });
  });

  it('exposes the P0 health alias', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, version: expect.any(String) });
  });

  it('reports database readiness', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true, version: expect.any(String), database: 'connected' });
  });

  it('returns 503 when database readiness fails', async () => {
    const unavailableApp = await buildApp(config, {
      checkDatabase: async () => false,
      database: database.db,
    });

    try {
      const response = await unavailableApp.inject({ method: 'GET', url: '/api/health/ready' });
      expect(response.statusCode).toBe(503);
      expect(response.headers['x-regency-revision']).toBe('unknown');
      expect(response.json()).toEqual({
        ok: false,
        version: expect.any(String),
        database: 'disconnected',
      });
    } finally {
      await unavailableApp.close();
    }
  });
});
