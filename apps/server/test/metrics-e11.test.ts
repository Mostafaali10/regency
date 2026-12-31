import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';
import { resetMetrics } from '../src/lib/metrics.js';
import { createRateLimiter, resetAllRateLimiters } from '../src/lib/rate-limit.js';

const base = {
  NODE_ENV: 'test' as const,
  DATABASE_URL: 'postgres://regency:test@localhost:5432/regency_test',
  SESSION_SECRET: 'test-session-secret-000000000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'silent' as const,
};

const config = loadConfig(base);
const database = createDb(config.DATABASE_URL);

const app = await buildApp(config, {
  checkDatabase: async () => true,
  database: database.db,
});

const tokenConfig = loadConfig({ ...base, METRICS_TOKEN: 'e11-metrics-token-0123456789' });
const tokenApp = await buildApp(tokenConfig, {
  checkDatabase: async () => true,
  database: database.db,
});

afterAll(async () => {
  await app.close();
  await tokenApp.close();
  await database.close();
});

beforeEach(() => {
  resetMetrics();
  resetAllRateLimiters();
});

/** The value of one series in a scrape, or null when the scrape does not carry it. */
function valueOf(text: string, series: string): number | null {
  const line = text.split('\n').find((entry) => entry.startsWith(`${series} `));
  return line === undefined ? null : Number(line.slice(series.length + 1));
}

describe('E11: the deployment can see what it is doing', () => {
  it('R26 exposes the zero gauge and refusal counter before any device or refusal', async () => {
    await app.inject({ method: 'GET', url: '/api/health' });
    const { body } = await app.inject({ method: 'GET', url: '/metrics' });
    expect.soft(valueOf(body, 'regency_agent_connections_open')).toBe(0);
    expect.soft(valueOf(body, 'regency_rate_limit_refusals_total')).toBe(0);
    expect(body).toContain('regency_http_request_duration_ms_sum{');
    expect(body).toContain('regency_http_request_duration_ms_count{');
    expect(body).toContain('regency_http_requests_total{');
  });

  it('counts the requests it answers, by route and status', async () => {
    await app.inject({ method: 'GET', url: '/api/health' });
    await app.inject({ method: 'GET', url: '/api/health' });

    const scrape = await app.inject({ method: 'GET', url: '/metrics' });
    expect(scrape.statusCode).toBe(200);
    expect(scrape.headers['content-type']).toContain('text/plain');

    const body = scrape.body;
    expect(valueOf(body, 'regency_http_requests_total{method="GET",route="/api/health",status="200"}')).toBe(2);
    // The scrape itself is not traffic: counting it would make every request look like two.
    expect(body).not.toContain('route="/metrics"');
    // Latency comes out as a summary, so a dashboard can read an average without a histogram.
    expect(valueOf(body, 'regency_http_request_duration_ms_count{route="/api/health"}')).toBe(2);
    expect(body).toContain('regency_build_info{version=');
  });

  it('keeps the numbers on the machine until a token is configured', async () => {
    const local = await app.inject({ method: 'GET', url: '/metrics' });
    expect(local.statusCode).toBe(200);

    const remote = await app.inject({ method: 'GET', url: '/metrics', remoteAddress: '203.0.113.5' });
    expect(remote.statusCode).toBe(403);
    expect(remote.json()).toMatchObject({ code: 'E_METRICS_LOCAL_ONLY' });
  });

  it('asks for the token when the deployment set one, and refuses a wrong one', async () => {
    await tokenApp.inject({ method: 'GET', url: '/api/health' });

    const missing = await tokenApp.inject({ method: 'GET', url: '/metrics' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toMatchObject({ code: 'E_METRICS_TOKEN' });

    const wrong = await tokenApp.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer e11-metrics-token-0000000000' },
    });
    expect(wrong.statusCode).toBe(401);

    const right = await tokenApp.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer e11-metrics-token-0123456789' },
    });
    expect(right.statusCode).toBe(200);
    expect(
      valueOf(right.body, 'regency_http_requests_total{method="GET",route="/api/health",status="200"}'),
    ).toBe(1);
  });

  it('counts a refusal, so a limiter that is doing its job is visible', async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, name: 'e11-test' });

    expect(await limiter.check('caller')).toBe(true);
    expect(await limiter.check('caller')).toBe(false);

    const scrape = await app.inject({ method: 'GET', url: '/metrics' });
    expect(valueOf(scrape.body, 'regency_rate_limit_refusals_total{namespace="e11-test"}')).toBe(1);
  });
});
