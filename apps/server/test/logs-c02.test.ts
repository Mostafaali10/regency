import { sql } from 'drizzle-orm';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { loadConfig } from '../src/lib/config.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: process.env.DATABASE_URL,
  SESSION_SECRET: 'c02-session-secret-00000000000000',
  EMAIL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  MCP_BASE_URL: 'http://localhost:3001',
  LOG_LEVEL: 'info',
});

const database = createDb(config.DATABASE_URL);
const sink = new PassThrough();
let written = '';
sink.on('data', chunk => {
  written += chunk.toString();
});
const app = await buildApp(config, {
  checkDatabase: () => database.ping(),
  database: database.db,
  logStream: sink,
});

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('C02: the log line says what happened and nothing it should not', () => {
  it('keeps body, tool values, paths and database failures out of logs', async () => {
    const markers = ['body', 'argument', 'path', 'database'].map(k => k + '-' + Date.now());
    let databaseFailure = '';
    app.post('/test-log-failure', async () => {
      try {
        await database.db.execute(sql`select ${markers[3]}::integer`);
      } catch (error) {
        databaseFailure = String((error as Error).cause ?? error);
        throw error;
      }
    });
    const response = await app.inject({ method: 'POST', url: '/test-log-failure',
      payload: { message: markers[0], params: { name: 'fs_write', arguments: {
        content: markers[1], path: 'folder/' + markers[2] + '.txt',
      } } } });
    expect(response.statusCode).toBe(500);
    expect(databaseFailure).toContain(markers[3]);
    expect(written).toContain('/test-log-failure');
    for (const marker of markers) expect(written).not.toContain(marker);
  });

  it('never writes the query string, a header value or an error message', async () => {
    const canary = 'CANARY-c02-' + Date.now();
    await app.inject({
      method: 'GET',
      url: '/api/audit?code=' + canary + '&state=' + canary,
      headers: { 'x-canary': canary, authorization: 'Bearer ' + canary },
    });
    await app.inject({ method: 'GET', url: '/api/does-not-exist-' + canary });
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(written.length).toBeGreaterThan(0);
    expect(written).not.toContain(canary);
    expect(written).toContain('/api/audit');
  });
});
